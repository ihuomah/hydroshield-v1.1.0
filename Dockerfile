# Shared hardened container image for all HydroShield services.
# Base image pinned by digest for reproducible builds.
ARG BASE_IMAGE=python:3.14.11-alpine3.25@sha256:9d944bbbe74e157fd2489f44c5217fdf29c5edde90a11f1a99626570ae0ce193
FROM ${BASE_IMAGE}

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app
COPY requirements.txt .
RUN python -m pip install --no-cache-dir -r requirements.txt \
    && python -m pip check \
    && python -m pip uninstall --yes pip \
    && rm -rf /usr/local/lib/python3.14/ensurepip

COPY common ./common
COPY plant ./plant
COPY guard ./guard
COPY verifier ./verifier
COPY attack ./attack
COPY hmi ./hmi
COPY evaluation/__init__.py evaluation/isolation_check.py ./evaluation/

RUN addgroup -g 10001 hydro \
    && adduser -D -H -u 10001 -G hydro -s /sbin/nologin hydro \
    && mkdir /data && chown hydro:hydro /data
USER hydro
