# Plain multi-arch Python image; the app uses only the standard library.
FROM python:3.12-alpine

RUN apk add --no-cache tzdata openssl

ENV PYTHONUNBUFFERED=1 \
    DATA_DIR=/data \
    PORT=8099 \
    INGRESS_ONLY=1

WORKDIR /app
COPY app/ /app/

CMD ["python3", "/app/server.py"]
