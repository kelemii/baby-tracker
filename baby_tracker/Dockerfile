# Plain multi-arch Python image; the app uses the standard library plus Anthropic's SDK for note scanning.
FROM python:3.12-alpine

RUN apk add --no-cache tzdata openssl

# Anthropic's SDK, used only to scan handwritten notes. If it can't be installed
# on this platform the add-on still builds; scanning just shows as unavailable.
RUN pip install --no-cache-dir "anthropic>=2.23,<3" || echo "anthropic SDK not installed: note scanning disabled"

ENV PYTHONUNBUFFERED=1 \
    DATA_DIR=/data \
    PORT=8099 \
    INGRESS_ONLY=1

WORKDIR /app
COPY app/ /app/

CMD ["python3", "/app/server.py"]
