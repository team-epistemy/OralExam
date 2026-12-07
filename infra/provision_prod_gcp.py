"""Bring up the GCP `epistemy-prod` project — the isolated production stack.

This is a PLAN/PRINT helper (like infra/deploy_gcp.py), not an auto-provisioner.
Standing up a prod project (billing link, Cloud SQL, org policy, public ingress)
is destructive/outward and must be run deliberately by a human as info@epistemy.ai
(Org + Billing admin) — and the agent auto-classifier blocks these gcloud mutations
anyway. So this script PRINTS the ordered commands to run via the `!` prefix, and a
`--check` mode reports what already exists (read-only).

Principle: prod runs the SAME image as dev (promote the validated digest), with
everything else isolated — separate project, Cloud SQL, bucket, secrets, GCIP.

Usage (from repo root):
  PYTHONPATH=. python3 -m infra.provision_prod_gcp            # print the full plan
  PYTHONPATH=. python3 -m infra.provision_prod_gcp --check    # read-only: what exists
  PYTHONPATH=. python3 -m infra.provision_prod_gcp --promote-from-digest sha256:...  # fill the promote step
"""
from __future__ import annotations

import subprocess
import sys

ORG = "739134224755"                 # epistemy.ai
BILLING = "013138-D5550E-1DA7B1"
PROJECT = "epistemy-prod"
REGION = "us-west1"
RUNTIME_SA = f"epistemy-run@{PROJECT}.iam.gserviceaccount.com"
SQL_INSTANCE = "epistemy-pg-prod"
CLOUDSQL_CONN = f"{PROJECT}:{REGION}:{SQL_INSTANCE}"
SERVICE = "epistemy-backend-prod"
MIGRATE_JOB = "epistemy-migrate-prod"
AR_REPO = "epistemy"
# Prod image lives in prod's Artifact Registry; populated by promoting a dev digest.
AR_IMAGE = f"{REGION}-docker.pkg.dev/{PROJECT}/{AR_REPO}/epistemy-backend:latest"
DEV_AR = f"{REGION}-docker.pkg.dev/epistemy-dev/{AR_REPO}/epistemy-backend"
DOMAIN = "api.epistemy.ai"

APIS = [
    "run.googleapis.com", "sqladmin.googleapis.com", "secretmanager.googleapis.com",
    "artifactregistry.googleapis.com", "cloudbuild.googleapis.com",
    "compute.googleapis.com", "identitytoolkit.googleapis.com", "aiplatform.googleapis.com",
]

# Runtime env for prod Cloud Run — mirrors dev's live set but points at PROD resources.
# NOTE: <PROJNUM> (GCS bucket) and the GCIP api key are filled after Phase 0/2.
ENV = {
    "EPISTEMY_SECRETS_PROVIDER": "gcp",
    "EPISTEMY_GCP_PROJECT": PROJECT,
    "GOOGLE_CLOUD_PROJECT": PROJECT,
    "EPISTEMY_ENV": "prod",
    "EPISTEMY_DB_HOST": f"/cloudsql/{CLOUDSQL_CONN}",
    "EPISTEMY_GCS_BUCKET": f"epistemy-materials-prod-<PROJNUM>",
    "EPISTEMY_AUTH_PROVIDER": "gcip",
    "EPISTEMY_EMBED_PROVIDER": "vertex",
    "EPISTEMY_VERTEX_LOCATION": "us-central1",
    # EPISTEMY_GCIP_API_KEY=<prod browser key>, EPISTEMY_PUBSUB_* — add when created.
}


def _env_flag() -> str:
    return ",".join(f"{k}={v}" for k, v in ENV.items())


def phase0_project() -> list[str]:
    return [
        f"gcloud projects create {PROJECT} --organization={ORG}",
        f"gcloud billing projects link {PROJECT} --billing-account={BILLING}",
        f"gcloud services enable {' '.join(APIS)} --project {PROJECT}",
        f"gcloud iam service-accounts create epistemy-run --project {PROJECT}",
        f"# grant {RUNTIME_SA}: roles/secretmanager.secretAccessor, cloudsql.client,",
        f"#   logging.logWriter, firebaseauth.admin (project-level); storage.objectAdmin on the bucket.",
    ]


def phase1_data() -> list[str]:
    return [
        "# Cloud SQL — HA, private IP, PITR, deletion-protection ON (prod hardening):",
        (f"gcloud sql instances create {SQL_INSTANCE} --project {PROJECT} "
         f"--database-version=POSTGRES_16 --region={REGION} --tier=db-custom-2-7680 "
         f"--availability-type=REGIONAL --no-assign-ip "
         f"--backup-start-time=08:00 --enable-point-in-time-recovery --deletion-protection"),
        f"gcloud sql databases create epistemy --instance {SQL_INSTANCE} --project {PROJECT}",
        "# create role epistemy_app (NOBYPASSRLS/NOCREATEDB/NOCREATEROLE); store creds in Secret Manager.",
        "# GCS — uniform access, PAP on, lifecycle (proctoring/ 90d covers answer-audio):",
        f"gcloud storage buckets create gs://epistemy-materials-prod-<PROJNUM> --project {PROJECT} "
        f"--location={REGION} --uniform-bucket-level-access --public-access-prevention",
        "# Secrets — FRESH prod creds (never reuse dev); distinct prod API keys:",
        f"#   db-prod, db-app-prod, anthropic-api-key-prod, elevenlabs-api-key-prod, azure-speech-key-prod",
    ]


def phase2_auth() -> list[str]:
    return [
        "# Identity Platform: enable via console (one-time; ~90s propagation), prod authorized",
        "#   domains only (prod SPA origin). Backend JWT: issuer securetoken.google.com/epistemy-prod,",
        "#   audience epistemy-prod. Capture the prod browser API key → EPISTEMY_GCIP_API_KEY.",
    ]


def phase3_image_and_deploy(digest: str | None) -> list[str]:
    src = f"{DEV_AR}@{digest}" if digest else f"{DEV_AR}@sha256:<VALIDATED_DEV_DIGEST>"
    return [
        "# Promote the EXACT dev-validated digest (do NOT rebuild for prod):",
        f"gcloud artifacts repositories create {AR_REPO} --project {PROJECT} "
        f"--repository-format=docker --location={REGION}  # once",
        f"gcloud artifacts docker tags add {src} {AR_IMAGE}",
        "# Migrate prod DB FIRST (fresh schema; app.org_id-safe migrate):",
        (f"gcloud run jobs deploy {MIGRATE_JOB} --project {PROJECT} --region {REGION} "
         f"--image {AR_IMAGE} --service-account {RUNTIME_SA} "
         f"--set-cloudsql-instances {CLOUDSQL_CONN} --set-env-vars {_env_flag()} "
         f"--args migrate --max-retries 0 "
         f"&& gcloud run jobs execute {MIGRATE_JOB} --project {PROJECT} --region {REGION} --wait"),
        "# Deploy prod service (min-instances 1, deletion-protection):",
        (f"gcloud run deploy {SERVICE} --project {PROJECT} --region {REGION} --image {AR_IMAGE} "
         f"--service-account {RUNTIME_SA} --add-cloudsql-instances {CLOUDSQL_CONN} "
         f"--min-instances 1 --memory 2Gi --cpu 2 --no-allow-unauthenticated "
         f"--set-env-vars {_env_flag()}"),
        "# NEVER run seed-cohort against prod.",
    ]


def phase4_ingress() -> list[str]:
    return [
        f"# Public ingress at {DOMAIN}: external Application LB + managed cert + static IP",
        f"#   → serverless NEG → {SERVICE}. See infra deploy sketch. Resolve allUsers org-policy",
        "#   exception (or IAP) for prod specifically.",
    ]


def phase5_guardrails() -> list[str]:
    return [
        "# Budget alert (prod ceiling); verify backups + a restore test; log sink + 5xx/DB alerting.",
    ]


def check() -> None:
    """Read-only: report which prod resources already exist."""
    def ok(cmd: list[str]) -> bool:
        return subprocess.call(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) == 0
    print("project:",  "exists" if ok(["gcloud", "projects", "describe", PROJECT]) else "MISSING")
    print("sql:",      "exists" if ok(["gcloud", "sql", "instances", "describe", SQL_INSTANCE, "--project", PROJECT]) else "MISSING")
    print("service:",  "exists" if ok(["gcloud", "run", "services", "describe", SERVICE, "--project", PROJECT, "--region", REGION]) else "MISSING")


def main() -> None:
    if "--check" in sys.argv:
        check(); return
    digest = None
    if "--promote-from-digest" in sys.argv:
        i = sys.argv.index("--promote-from-digest")
        digest = sys.argv[i + 1] if i + 1 < len(sys.argv) else None
    print("# epistemy-prod bring-up — run each block as info@epistemy.ai via `!` (mutations are")
    print("# classifier-blocked for the agent). Replace <PROJNUM>/<VALIDATED_DEV_DIGEST>/keys.\n")
    for title, lines in [
        ("PHASE 0 — project + IAM", phase0_project()),
        ("PHASE 1 — data stores (isolated)", phase1_data()),
        ("PHASE 2 — auth (GCIP)", phase2_auth()),
        ("PHASE 3 — promote image + migrate + deploy", phase3_image_and_deploy(digest)),
        ("PHASE 4 — public ingress", phase4_ingress()),
        ("PHASE 5 — guardrails", phase5_guardrails()),
    ]:
        print(f"### {title}")
        for ln in lines:
            print(ln)
        print()


if __name__ == "__main__":
    main()
