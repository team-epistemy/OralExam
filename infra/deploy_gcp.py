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

Usage (from repo root):  PYTHONPATH=. python3 -m infra.deploy_gcp [--build]
  --build : run `gcloud builds submit` (otherwise just prints all commands).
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


def main() -> None:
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


if __name__ == "__main__":
    main()
