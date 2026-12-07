"""Deploy the backend to GCP Cloud Run (dev) — the GCP analog of infra/redeploy_app.py.

Builds the API image with Cloud Build → Artifact Registry, then deploys it to the
`epistemy-backend-dev` Cloud Run service, then prints the migrate-job command.

Reality checks (read before running):
- The image is **API-only** — the SPA lives on Vercel, so this does NOT ship frontend
  changes. Frontend goes out via a Vercel deploy pointed at the GCP backend.
- `gcloud run deploy` is blocked by the agent auto-classifier, so this script BUILDS
  the image and then PRINTS the exact `gcloud run deploy` + migrate commands for a
  human to run via the `!` prefix. It does not invoke the deploy itself.
- Requires an interactive `gcloud auth login` first (the runtime can't prompt).
- Env/flags below mirror the 2026-10-15 bring-up. Before deploying, confirm against the
  live service: `gcloud run services describe epistemy-backend-dev --region us-west1`.

Usage (from repo root):  PYTHONPATH=. python3 -m infra.deploy_gcp [--build] [--promote]
  --build   : run `gcloud builds submit` (otherwise just prints all commands).
  --promote : resolve the current dev :latest digest and print the dev→prod
              promotion + prod migrate/deploy commands (build once, promote the
              exact validated digest — never rebuild for prod). See also
              infra/provision_prod_gcp.py for the one-time prod bring-up.
"""
from __future__ import annotations

import subprocess
import sys

PROJECT = "epistemy-dev"
REGION = "us-west1"
SERVICE = "epistemy-backend-dev"
AR_IMAGE = f"{REGION}-docker.pkg.dev/{PROJECT}/epistemy/epistemy-backend:latest"
RUNTIME_SA = "epistemy-run@epistemy-dev.iam.gserviceaccount.com"
CLOUDSQL = "epistemy-dev:us-west1:epistemy-pg-dev"
GCS_BUCKET = "epistemy-materials-dev-1036797733684"

# Full runtime env — `gcloud run deploy --set-env-vars` REPLACES the set, so every
# var the service needs must be listed here (confirm against `services describe`).
ENV = {
    "EPISTEMY_SECRETS_PROVIDER": "gcp",
    "EPISTEMY_GCP_PROJECT": PROJECT,
    "GOOGLE_CLOUD_PROJECT": PROJECT,
    "EPISTEMY_ENV": "dev",
    "EPISTEMY_ACCOUNT": "883353268066",
    "EPISTEMY_DB_HOST": f"/cloudsql/{CLOUDSQL}",
    "EPISTEMY_GCS_BUCKET": GCS_BUCKET,
    # Auth stays cognito until the GCIP cutover (do not flip here).
    # Pub/Sub topic/sub are set on the service already; include if re-creating.
}


def _run(cmd: list[str]) -> int:
    print("+ " + " ".join(cmd), flush=True)
    return subprocess.call(cmd)


def build() -> None:
    rc = _run(["gcloud", "builds", "submit", "--project", PROJECT,
               "--tag", AR_IMAGE, "."])
    if rc != 0:
        sys.exit(f"cloud build failed (rc={rc})")
    print(f"\nimage built: {AR_IMAGE}\n")


def deploy_command() -> str:
    # IMAGE-ONLY swap. The port adds NO new backend env vars, and the live service
    # carries vars this script must not clobber (EPISTEMY_AUTH_PROVIDER=gcip, the
    # GCIP api key, Pub/Sub, Vertex). `gcloud run deploy --image` WITHOUT
    # --set-env-vars preserves the existing env/SA/cloudsql/resources — so we only
    # swap the container image. (Confirmed against `services describe` 2026-12-05.)
    return (
        f"gcloud run deploy {SERVICE} --project {PROJECT} --region {REGION} "
        f"--image {AR_IMAGE}"
    )


def migrate_command() -> str:
    # One-off migrate: run the container's `migrate` subcommand with Cloud SQL attached.
    # (Idempotent — applies every migration_0NN present, incl. 033/034/035.)
    # `migrate` is an ARG to the image ENTRYPOINT (python -m backend.app.main), so
    # use --args (NOT --command, which overrides the entrypoint). `jobs deploy`
    # MERGES spec, so delete any existing job first — otherwise a previously-set
    # --command sticks and keeps overriding the entrypoint (no --clear-command in
    # gcloud 565). Delete is harmless: it's a stateless one-off runner.
    return (
        f"gcloud run jobs delete epistemy-migrate --project {PROJECT} --region {REGION} --quiet 2>/dev/null; "
        f"gcloud run jobs deploy epistemy-migrate --project {PROJECT} --region {REGION} "
        f"--image {AR_IMAGE} --service-account {RUNTIME_SA} "
        f"--set-cloudsql-instances {CLOUDSQL} "
        f"--set-env-vars {','.join(f'{k}={v}' for k, v in ENV.items())} "
        f"--args migrate --max-retries 0 "
        f"&& gcloud run jobs execute epistemy-migrate --project {PROJECT} --region {REGION} --wait"
    )


# ── dev → prod promotion ──────────────────────────────────────────────────────
# Promote the EXACT digest validated in dev; prod NEVER rebuilds. Mirrors the prod
# resources in infra/provision_prod_gcp.py.
PROD_PROJECT = "epistemy-prod"
PROD_SERVICE = "epistemy-backend-prod"
PROD_CLOUDSQL = f"{PROD_PROJECT}:{REGION}:epistemy-pg-prod"
PROD_IMAGE = f"{REGION}-docker.pkg.dev/{PROD_PROJECT}/epistemy/epistemy-backend:latest"
PROD_RUNTIME_SA = f"epistemy-run@{PROD_PROJECT}.iam.gserviceaccount.com"


def _dev_latest_digest() -> str | None:
    """Resolve the digest behind dev's :latest (read-only). None if unauthed/absent."""
    out = subprocess.run(
        ["gcloud", "artifacts", "docker", "images", "describe", AR_IMAGE,
         "--project", PROJECT, "--format=value(image_summary.digest)"],
        capture_output=True, text=True)
    d = out.stdout.strip()
    return d or None


def promote() -> None:
    """Print the dev→prod promotion + prod migrate/deploy commands, pinned to the
    digest currently behind dev :latest. A human runs them (classifier-blocked)."""
    digest = _dev_latest_digest()
    dev_ref = f"{AR_IMAGE.rsplit(':', 1)[0]}@{digest}" if digest else \
        f"{AR_IMAGE.rsplit(':', 1)[0]}@sha256:<DEV_DIGEST — `gcloud auth login` then rerun to auto-fill>"
    prod_env = {**ENV, "EPISTEMY_GCP_PROJECT": PROD_PROJECT, "GOOGLE_CLOUD_PROJECT": PROD_PROJECT,
                "EPISTEMY_ENV": "prod", "EPISTEMY_DB_HOST": f"/cloudsql/{PROD_CLOUDSQL}",
                "EPISTEMY_GCS_BUCKET": "epistemy-materials-prod-<PROJNUM>"}
    # prod runs GCIP (dev may still be cognito); do not carry EPISTEMY_ACCOUNT (AWS-only).
    prod_env.pop("EPISTEMY_ACCOUNT", None)
    prod_env["EPISTEMY_AUTH_PROVIDER"] = "gcip"
    env_flag = ",".join(f"{k}={v}" for k, v in prod_env.items())
    print(f"# Promoting dev digest: {digest or '(unresolved — auth first)'}\n")
    print("# 1) tag the validated dev digest into prod Artifact Registry:")
    print(f"  gcloud artifacts docker tags add {dev_ref} {PROD_IMAGE}\n")
    print("# 2) migrate prod Cloud SQL (fresh/idempotent; app.org_id-safe):")
    print(f"  gcloud run jobs delete {PROD_SERVICE}-migrate --project {PROD_PROJECT} --region {REGION} --quiet 2>/dev/null; "
          f"gcloud run jobs deploy {PROD_SERVICE}-migrate --project {PROD_PROJECT} --region {REGION} "
          f"--image {PROD_IMAGE} --service-account {PROD_RUNTIME_SA} "
          f"--set-cloudsql-instances {PROD_CLOUDSQL} --set-env-vars {env_flag} "
          f"--args migrate --max-retries 0 "
          f"&& gcloud run jobs execute {PROD_SERVICE}-migrate --project {PROD_PROJECT} --region {REGION} --wait\n")
    print("# 3) deploy prod (min-instances 1; verify prod env/secrets exist first):")
    print(f"  gcloud run deploy {PROD_SERVICE} --project {PROD_PROJECT} --region {REGION} --image {PROD_IMAGE} "
          f"--service-account {PROD_RUNTIME_SA} --add-cloudsql-instances {PROD_CLOUDSQL} "
          f"--min-instances 1 --memory 2Gi --cpu 2 --no-allow-unauthenticated --set-env-vars {env_flag}\n")
    print("Prereq: run infra/provision_prod_gcp.py first (project/SQL/secrets/GCIP must exist).")


def main() -> None:
    if "--promote" in sys.argv:
        promote(); return
    if "--build" in sys.argv:
        build()
    else:
        print("(skipping build; pass --build to run `gcloud builds submit`)\n")
        print("Build:\n  gcloud builds submit --project %s --tag %s .\n" % (PROJECT, AR_IMAGE))
    print("Then a human runs (classifier blocks `gcloud run deploy` for the agent):\n")
    print("  # 1) apply migrations 033/034/035 (idempotent):")
    print("  " + migrate_command() + "\n")
    print("  # 2) deploy the new image:")
    print("  " + deploy_command() + "\n")
    print("Verify: gcloud run services describe %s --region %s --format='value(status.url,status.latestReadyRevisionName)'"
          % (SERVICE, REGION))
    print("\nPromote dev→prod: PYTHONPATH=. python3 -m infra.deploy_gcp --promote")


if __name__ == "__main__":
    main()
