# Plain multi-arch Python image; the app uses the standard library plus Anthropic's SDK for note scanning.
#
# The image is named by its digest (Python 3.12.16 on Alpine 3.25, every
# architecture the add-on supports), so a rebuild on the Pi starts from exactly
# this image rather than whatever the tag points to that day. To move to a newer
# one, run `docker buildx imagetools inspect python:3.12-alpine` and copy the
# version and the Digest line here.
FROM python:3.12.16-alpine3.25@sha256:3ed2b2d6f92e4b4fce1ae0ea0e6759f05799626387ec288962e947565ab7d3dc

RUN apk add --no-cache tzdata openssl

# Anthropic's SDK, used only to scan handwritten notes: exact versions, checked
# against the hashes in requirements.txt, ready-built packages only (nothing is
# compiled and no package's own build script runs). If that isn't possible on
# this platform the add-on still builds; scanning just shows as unavailable.
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --disable-pip-version-check --require-hashes --only-binary :all: \
        -r /tmp/requirements.txt \
    || echo "anthropic SDK not installed: note scanning disabled"

ENV PYTHONUNBUFFERED=1 \
    DATA_DIR=/data \
    PORT=8099 \
    INGRESS_ONLY=1

WORKDIR /app
COPY app/ /app/

CMD ["python3", "/app/server.py"]
