"""Read a photo of a handwritten baby log with Claude and return the entries.

The browser shrinks the photo and sends it here; this sends it to Anthropic's
API with the family's recent food names and shorthand, and returns the entries
for the review screen. Nothing is saved here. The API key comes from the
add-on's Configuration tab and is never logged or sent to the browser.
"""
import json

try:
    import anthropic
except ImportError:  # not installed (e.g. a platform without wheels): scanning is off
    anthropic = None

MODELS = {"sonnet": "claude-sonnet-5-5", "haiku": "claude-haiku-5-5"}

SHORTHAND = {
    "pee": "wet diaper", "poop": "dirty diaper", "poop/pee": "wet and dirty diaper (both)",
    "brocc": "broccoli", "spin": "spinach", "pb": "peanut butter", "pkin": "pumpkin",
    "sw pot": "sweet potato", "avo": "avocado", "oz": "fluid ounces",
}

SYSTEM = """You read photos of handwritten logs of a baby's day (feeds, diapers, naps) and turn every entry into structured data for a baby-tracking app. A parent reviews your result before anything is saved, so mark doubt instead of hiding it.

How these notes work:
- Each entry starts with a time, then what happened. Entries are in time order through one day, starting in the morning. Use 24-hour times: when a time is smaller than the one before it, it is afternoon (2:45 after 12:45 is 14:45).
- Text that continues on the next line without its own time belongs to the entry above it, even when it lands beside the start of the next entry (for example a food word wrapping past a list like "pear/pea/").
- "Xoz milk" or "milk ~Xoz" is a bottle of X ounces. "formula" means a formula bottle; otherwise contents are milk.
- "nap to H:MM" is a nap with an end time.
- "pouch" means a squeeze pouch of the foods listed after it. Foods are separated by "/".
- A fraction or number before or after a food, like "(1/4)" or "1 1/2", is the portion as written.
- Pictures or stickers on the paper may cover parts of the writing.

Rules:
- One entry per timed line. Never invent an entry, and never split one entry into two.
- Expand shorthand and abbreviations into full food names.
- When the handwriting fits one of the family's known foods, prefer that spelling.
- When any part (time, amount, food, portion) is hard to read or you are choosing between readings, give your best reading and say what is uncertain in "unsure", naming the other likely reading. Leave "unsure" empty only when you are confident."""

SCHEMA = {
    "type": "object",
    "properties": {
        "entries": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "time": {"type": "string", "description": "24-hour HH:MM"},
                    "end_time": {"type": "string", "description": "24-hour HH:MM for a nap's end, else empty"},
                    "type": {"type": "string", "enum": ["diaper", "bottle", "solids", "sleep", "note"]},
                    "diaper": {"type": "string", "enum": ["wet", "dirty", "mixed", "dry", "none"]},
                    "amount_oz": {"type": "number", "description": "bottle ounces, 0 if not a bottle"},
                    "contents": {"type": "string", "enum": ["milk", "formula", "none"]},
                    "foods": {"type": "array", "items": {"type": "string"}},
                    "pouch": {"type": "boolean"},
                    "portion": {"type": "string", "description": "portion as written, e.g. 1/4, else empty"},
                    "raw": {"type": "string", "description": "the entry's text as written"},
                    "unsure": {"type": "string", "description": "what is uncertain, else empty"},
                },
                "required": ["time", "end_time", "type", "diaper", "amount_oz", "contents", "foods",
                             "pouch", "portion", "raw", "unsure"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["entries"],
    "additionalProperties": False,
}


class ScanError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def available():
    return anthropic is not None


def read_notes(api_key, model_key, image_b64, media_type, foods):
    if anthropic is None:
        raise ScanError("Scanning isn't available in this install of the add-on.", 503)
    if not api_key:
        raise ScanError("Add your Anthropic API key in the add-on's Configuration tab to scan notes.", 409)
    model = MODELS.get(model_key, MODELS["sonnet"])
    context = "Shorthand this family uses:\n" + "\n".join(f"- {k} = {v}" for k, v in SHORTHAND.items())
    if foods:
        context += "\n\nFoods this family has logged before:\n" + ", ".join(foods)
    content = [
        {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": image_b64}},
        {"type": "text", "text": context + "\n\nRead every entry in this photo."},
    ]
    params = dict(
        model=model, max_tokens=16000, system=SYSTEM,
        messages=[{"role": "user", "content": content}],
        output_config={"format": {"type": "json_schema", "schema": SCHEMA}},
    )
    client = anthropic.Anthropic(api_key=api_key, timeout=180.0)
    try:
        if model_key == "haiku":  # no server-side fallback for Haiku
            resp = client.messages.create(**params)
        else:  # if Sonnet declines, the API retries on a fallback model in the same call
            resp = client.beta.messages.create(**params, betas=["server-side-fallback-2026-07-01"], fallbacks="default")
    except anthropic.AuthenticationError:
        raise ScanError("Anthropic didn't accept the API key. Check it in the add-on's Configuration tab.", 409)
    except anthropic.PermissionDeniedError:
        raise ScanError("This API key isn't allowed to use that model.", 409)
    except anthropic.RateLimitError:
        raise ScanError("Anthropic is busy or your account hit a limit. Try again in a minute.", 503)
    except anthropic.BadRequestError as e:
        msg = str(getattr(e, "message", "") or e)
        if "credit" in msg.lower() or "billing" in msg.lower():
            raise ScanError("Your Anthropic account is out of credit. Add some in the Claude Console.", 402)
        raise ScanError("The photo couldn't be read. Try a smaller or clearer photo.", 400)
    except anthropic.APIStatusError as e:
        if e.status_code in (500, 503, 529):
            raise ScanError("Anthropic is busy right now. Try again in a minute.", 503)
        raise ScanError(f"Anthropic returned an error ({e.status_code}). Try again shortly.", 502)
    except anthropic.APIConnectionError:
        raise ScanError("Couldn't reach Anthropic. Check the Pi's internet connection.", 502)

    if resp.stop_reason == "refusal":
        raise ScanError("The photo couldn't be read. Try another photo.", 422)
    if resp.stop_reason == "max_tokens":
        raise ScanError("The note was too long to read in one go. Try photographing half of it.", 422)
    text = next((b.text for b in resp.content if b.type == "text"), "")
    try:
        entries = json.loads(text)["entries"]
    except (ValueError, KeyError, TypeError):
        raise ScanError("The answer came back in an unexpected form. Try again.", 502)
    usage = resp.usage
    return {
        "entries": entries,
        "model": resp.model,
        "usage": {"input_tokens": usage.input_tokens, "output_tokens": usage.output_tokens},
    }
