# Secondary logical backup image, prepared only. No schedule or volume is activated.
# BUILD CONTEXT: docs/production/deploy-kit (contains the unchanged approved verifier).
# docker build -f docs/production/deploy-kit/backup/Dockerfile -t nook-backup:local docs/production/deploy-kit
# A future Railway service would use deploy-kit as its root and backup/Dockerfile.
# Railway build/mount behavior and this image remain NOT VERIFIED.
FROM postgres:17.11
RUN apt-get update \
 && apt-get install -y --no-install-recommends age ca-certificates curl python3 \
 && rm -rf /var/lib/apt/lists/*
COPY backup/backup.sh /usr/local/bin/nook-backup.sh
COPY verify_privileges.sql /usr/local/verify_privileges.sql
RUN chmod 0755 /usr/local/bin/nook-backup.sh
CMD ["/usr/local/bin/nook-backup.sh"]
