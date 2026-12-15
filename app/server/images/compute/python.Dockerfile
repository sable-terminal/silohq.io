# The container tier's Python image (ENG-624): CPython with the approved libraries, from requirements.lock only
# (pinned, every file's hash checked), and the compute runner. No compiler, no package manager left to reach out with:
# the image is built once, pinned by its digest and mirrored, so it runs on an air-gapped cell as it does here.
# Build: npm run compute:images (from app/server).
FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
COPY requirements.lock /opt/silo/requirements.lock
RUN pip install --no-cache-dir --root-user-action=ignore --require-hashes --only-binary=:all: -r /opt/silo/requirements.lock \
 && pip uninstall -y --root-user-action=ignore pip setuptools wheel || true
COPY computeRunner.py /opt/silo/computeRunner.py
ENV SILO_COMPUTE_KIND=python PYTHONDONTWRITEBYTECODE=1
USER 1000:1000
WORKDIR /tmp
ENTRYPOINT ["python3", "-I", "/opt/silo/computeRunner.py"]
CMD ["--stdio"]
