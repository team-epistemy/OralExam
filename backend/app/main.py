"""Container entrypoint: `serve` runs the HTTP app, `worker` runs the consumer."""
from __future__ import annotations
import sys
import logging

from backend.config import load_settings

# Ensure all loggers emit INFO+ to stdout (CloudWatch captures stdout). The
# trace id (OT-13) lets a CloudWatch log line jump to its X-Ray trace.
logging.basicConfig(
    level=logging.INFO,
    format="%(levelname)s %(name)s [trace=%(otelTraceID)s]: %(message)s",
)
# Attach the trace-context filter so %(otelTraceID)s is always populated.
from backend.observability import install_log_correlation  # noqa: E402
install_log_correlation()


def serve() -> None:
    """Launch the FastAPI app under uvicorn on port 8080."""
    import uvicorn
    uvicorn.run("backend.app.http_app:app", host="0.0.0.0", port=8080)


def worker() -> None:
    """Build the SQS worker and consume ingest jobs until stopped."""
    from backend.app import factory
    w = factory.build_worker(load_settings())
    w.install_signals()
    w.run_forever()


def migrate() -> None:
    """Apply schema migrations. schema.sql only on first run (has DROP statements)."""
    import pathlib
    from backend.app import factory
    settings = load_settings()
    conn = factory.db_connection(settings)
    db_dir = pathlib.Path(__file__).resolve().parent.parent / "db"

    with conn.cursor() as cur:
        # Only apply schema.sql if the org table doesn't exist yet
        cur.execute(
            "SELECT EXISTS (SELECT 1 FROM information_schema.tables "
            "WHERE table_name = 'org')"
        )
        tables_exist = cur.fetchone()[0]

        if not tables_exist:
            sql_file = db_dir / "schema.sql"
            print(f"applying {sql_file.name} (first run) ...")
            cur.execute(sql_file.read_text())
        else:
            print("schema.sql skipped (tables already exist)")

        # Always apply migration_002 (uses IF NOT EXISTS, safe to re-run)
        migration = db_dir / "migration_002_modules.sql"
        if migration.exists():
            print(f"applying {migration.name} ...")
            cur.execute(migration.read_text())

        # Always apply migration_003 (uses IF NOT EXISTS, safe to re-run)
        migration_003 = db_dir / "migration_003_eds_formula.sql"
        if migration_003.exists():
            print(f"applying {migration_003.name} ...")
            cur.execute(migration_003.read_text())

        # Always apply migration_004 (uses IF NOT EXISTS, safe to re-run)
        migration_004 = db_dir / "migration_004_graph_stale.sql"
        if migration_004.exists():
            print(f"applying {migration_004.name} ...")
            cur.execute(migration_004.read_text())

        # Always apply migration_005 (RLS hardening; idempotent)
        migration_005 = db_dir / "migration_005_rls_hardening.sql"
        if migration_005.exists():
            print(f"applying {migration_005.name} ...")
            cur.execute(migration_005.read_text())

        # Always apply migration_006 (auth schema + resolver; idempotent)
        migration_006 = db_dir / "migration_006_auth_schema.sql"
        if migration_006.exists():
            print(f"applying {migration_006.name} ...")
            cur.execute(migration_006.read_text())

        # Always apply migration_007 (per-professor course ownership; idempotent)
        migration_007 = db_dir / "migration_007_course_owner.sql"
        if migration_007.exists():
            print(f"applying {migration_007.name} ...")
            cur.execute(migration_007.read_text())

        # Always apply migration_008 (assignment type; idempotent)
        migration_008 = db_dir / "migration_008_assignment_type.sql"
        if migration_008.exists():
            print(f"applying {migration_008.name} ...")
            cur.execute(migration_008.read_text())

        # Always apply migration_009 (grant DELETE on auth.enrollment for drops; idempotent)
        migration_009 = db_dir / "migration_009_enrollment_drop.sql"
        if migration_009.exists():
            print(f"applying {migration_009.name} ...")
            cur.execute(migration_009.read_text())

        # Always apply migration_010 (class_session table; idempotent)
        migration_010 = db_dir / "migration_010_class_sessions.sql"
        if migration_010.exists():
            print(f"applying {migration_010.name} ...")
            cur.execute(migration_010.read_text())

        # Always apply migration_011 (material.session_id; idempotent)
        migration_011 = db_dir / "migration_011_material_session.sql"
        if migration_011.exists():
            print(f"applying {migration_011.name} ...")
            cur.execute(migration_011.read_text())

        # Always apply migration_012 (class_session.in_scope_concepts; idempotent)
        migration_012 = db_dir / "migration_012_session_scope.sql"
        if migration_012.exists():
            print(f"applying {migration_012.name} ...")
            cur.execute(migration_012.read_text())

        # Always apply migration_013 (concept provenance; fixes cross-course leaks; idempotent)
        migration_013 = db_dir / "migration_013_concept_provenance.sql"
        if migration_013.exists():
            print(f"applying {migration_013.name} ...")
            cur.execute(migration_013.read_text())

        # Always apply migration_015 (exam_session.is_preview; idempotent)
        migration_015 = db_dir / "migration_015_session_preview.sql"
        if migration_015.exists():
            print(f"applying {migration_015.name} ...")
            cur.execute(migration_015.read_text())

        # Always apply migration_016 (dedupe class sessions + unique backstop; idempotent)
        migration_016 = db_dir / "migration_016_class_session_unique.sql"
        if migration_016.exists():
            print(f"applying {migration_016.name} ...")
            cur.execute(migration_016.read_text())

        # Always apply migration_017 (agent_simulation table + grant; idempotent)
        migration_017 = db_dir / "migration_017_agent_simulation.sql"
        if migration_017.exists():
            print(f"applying {migration_017.name} ...")
            cur.execute(migration_017.read_text())

        # Always apply migration_018 (agent_simulation_turn transcript; idempotent)
        migration_018 = db_dir / "migration_018_agent_simulation_turn.sql"
        if migration_018.exists():
            print(f"applying {migration_018.name} ...")
            cur.execute(migration_018.read_text())

        # Always apply migration_019 (qg_test_run bench history + grant; idempotent)
        migration_019 = db_dir / "migration_019_qg_test_run.sql"
        if migration_019.exists():
            print(f"applying {migration_019.name} ...")
            cur.execute(migration_019.read_text())

        # Always apply migration_020 (qg_test_question per-question + human eval; idempotent)
        migration_020 = db_dir / "migration_020_qg_test_question.sql"
        if migration_020.exists():
            print(f"applying {migration_020.name} ...")
            cur.execute(migration_020.read_text())

        # Always apply migration_021 (perf_probe records + grant; idempotent)
        migration_021 = db_dir / "migration_021_perf_probe.sql"
        if migration_021.exists():
            print(f"applying {migration_021.name} ...")
            cur.execute(migration_021.read_text())

        # Always apply migration_022 (perf_probe title + params columns; idempotent)
        migration_022 = db_dir / "migration_022_perf_probe_fields.sql"
        if migration_022.exists():
            print(f"applying {migration_022.name} ...")
            cur.execute(migration_022.read_text())

        # Always apply migration_023 (tone-lab experiments + examiner override; idempotent)
        migration_023 = db_dir / "migration_023_tone_lab.sql"
        if migration_023.exists():
            print(f"applying {migration_023.name} ...")
            cur.execute(migration_023.read_text())

        # Always apply migration_024 (examiner_config eval_mode toggle; idempotent)
        migration_024 = db_dir / "migration_024_examiner_config.sql"
        if migration_024.exists():
            print(f"applying {migration_024.name} ...")
            cur.execute(migration_024.read_text())

        # Always apply migration_025 (examiner_config text_first toggle; idempotent)
        migration_025 = db_dir / "migration_025_text_first.sql"
        if migration_025.exists():
            print(f"applying {migration_025.name} ...")
            cur.execute(migration_025.read_text())

        # Always apply migration_026 (public demo_link table; idempotent)
        migration_026 = db_dir / "migration_026_demo_link.sql"
        if migration_026.exists():
            print(f"applying {migration_026.name} ...")
            cur.execute(migration_026.read_text())

        # Always apply migration_027 (exam_session.question_overrides; idempotent)
        migration_027 = db_dir / "migration_027_session_overrides.sql"
        if migration_027.exists():
            print(f"applying {migration_027.name} ...")
            cur.execute(migration_027.read_text())

        # Always apply migration_028 (session_turn.audio_key; idempotent)
        migration_028 = db_dir / "migration_028_turn_audio.sql"
        if migration_028.exists():
            print(f"applying {migration_028.name} ...")
            cur.execute(migration_028.read_text())

        # Always apply migration_029 (exam_session.integrity_flags; idempotent)
        migration_029 = db_dir / "migration_029_integrity_flags.sql"
        if migration_029.exists():
            print(f"applying {migration_029.name} ...")
            cur.execute(migration_029.read_text())

        # Always apply migration_030 (course_member + creator backfill; idempotent)
        migration_030 = db_dir / "migration_030_course_member.sql"
        if migration_030.exists():
            print(f"applying {migration_030.name} ...")
            cur.execute(migration_030.read_text())

        # Always apply migration_031 (material.sort_order for display order; idempotent)
        migration_031 = db_dir / "migration_031_material_sort_order.sql"
        if migration_031.exists():
            print(f"applying {migration_031.name} ...")
            cur.execute(migration_031.read_text())

        # Our payoff/scheduler migrations, renumbered to 032–034 to sit after the
        # co-instructors line's 030/031 (avoids the filename clash).

        # Always apply migration_032 (topic_flag table, P-P-4.1; idempotent)
        migration_032 = db_dir / "migration_032_topic_flag.sql"
        if migration_032.exists():
            print(f"applying {migration_032.name} ...")
            cur.execute(migration_032.read_text())

        # Always apply migration_033 (assignment deadline digest cols, P-P-4.2; idempotent)
        migration_033 = db_dir / "migration_033_deadline_digest.sql"
        if migration_033.exists():
            print(f"applying {migration_033.name} ...")
            cur.execute(migration_033.read_text())

        # Always apply migration_034 (scheduled_notice reminder ledger, S-C-3.3; idempotent)
        migration_034 = db_dir / "migration_034_scheduled_notice.sql"
        if migration_034.exists():
            print(f"applying {migration_034.name} ...")
            cur.execute(migration_034.read_text())

        # Always apply migration_035 (join_link credential-free student links, S-E-1.1; idempotent)
        migration_035 = db_dir / "migration_035_join_link.sql"
        if migration_035.exists():
            print(f"applying {migration_035.name} ...")
            cur.execute(migration_035.read_text())

        # Always apply migration_036 (material.week, professor-assigned 0–30; idempotent)
        migration_036 = db_dir / "migration_036_material_week.sql"
        if migration_036.exists():
            print(f"applying {migration_036.name} ...")
            cur.execute(migration_036.read_text())

        # Always apply migration_037 (course.admin_support, per-course admin edit; idempotent)
        migration_037 = db_dir / "migration_037_course_admin_support.sql"
        if migration_037.exists():
            print(f"applying {migration_037.name} ...")
            cur.execute(migration_037.read_text())

        # Always apply migration_038 (session_turn.replaced for alternate questions; idempotent)
        migration_038 = db_dir / "migration_038_turn_replaced.sql"
        if migration_038.exists():
            print(f"applying {migration_038.name} ...")
            cur.execute(migration_038.read_text())

        # Epistemy+ pilot: recording manifest (exam_recording). Lives in the
        # epistemy_plus package; owner-run + grant + FORCE RLS. Idempotent.
        migration_epx_001 = (pathlib.Path(__file__).resolve().parent.parent.parent
                             / "epistemy_plus" / "db" / "migration_epx_001_exam_recording.sql")
        if migration_epx_001.exists():
            print(f"applying {migration_epx_001.name} ...")
            cur.execute(migration_epx_001.read_text())

    conn.commit()
    print("all schemas applied")


def clean() -> None:
    """Truncate all domain data (keep schema + org tenants) for a fresh test env."""
    from backend.app import factory
    conn = factory.db_connection(load_settings())
    with conn.cursor() as cur:
        cur.execute("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
        tables = [r[0] for r in cur.fetchall() if r[0] != "org"]
        if tables:
            cur.execute("TRUNCATE " + ", ".join(tables) + " RESTART IDENTITY CASCADE")
    conn.commit()
    print(f"cleaned {len(tables)} tables (kept 'org'): {sorted(tables)}")


def bootstrap() -> None:
    """Idempotently seed the platform org + a platform_admin (Cognito + app_user).

    Reads EPISTEMY_ADMIN_EMAIL, EPISTEMY_ADMIN_PASSWORD, EPISTEMY_ORG_NAME.
    If EPISTEMY_ADMIN_SUB is set the Cognito call is skipped (user already
    created out of band). Runs as the admin owner so it writes app_user past RLS.
    """
    import os
    import uuid
    from backend.app import factory
    from backend.auth.provision import cognito_admin_create, insert_app_user
    settings = load_settings()
    email = os.environ["EPISTEMY_ADMIN_EMAIL"]
    password = os.environ.get("EPISTEMY_ADMIN_PASSWORD")
    org_name = os.environ.get("EPISTEMY_ORG_NAME", "epistemy")
    sub = os.environ.get("EPISTEMY_ADMIN_SUB")
    if sub:
        print(f"using pre-created cognito sub for {email}")
    else:
        print("creating cognito user ...")
        cognito = factory.build_cognito_config(settings)
        sub = cognito_admin_create(cognito["user_pool_id"], email,
                                   cognito["region"], password)
    print("connecting to db ...")
    conn = factory.db_connection(settings)
    print("upserting org + app_user ...")
    with conn.cursor() as cur:
        cur.execute(
            """INSERT INTO org (org_id, org_name, title) VALUES (%s, %s, %s)
               ON CONFLICT (org_name) DO UPDATE SET title = EXCLUDED.title
               RETURNING org_id""",
            (str(uuid.uuid4()), org_name, org_name.title()))
        org_id = cur.fetchone()[0]
        insert_app_user(cur, sub, email, org_id, "platform_admin")
    conn.commit()
    print(f"bootstrap complete: admin={email} org={org_name}")


def smoke() -> None:
    """End-to-end AWS test: seed → upload → enqueue → poll worker to ready."""
    from backend.app import smoke_test
    smoke_test.run(load_settings())


def seed_cohort() -> None:
    """Seed N synthetic students against a real assignment (demo/test data).

    Usage: seed-cohort <course_name> <assignment_title> [n=10] [curve=bell] [domain]
    """
    from backend.app import seed_cohort as sc
    # Positional args, minus any --flags (e.g. --topic-profile 'DDM=0.4,Risk=0.5').
    raw = sys.argv[2:]
    topic_profile = None
    args = []
    i = 0
    while i < len(raw):
        if raw[i] == "--topic-profile" and i + 1 < len(raw):
            topic_profile = {}
            for pair in raw[i + 1].split(","):
                if "=" in pair:
                    k, v = pair.split("=", 1)
                    try:
                        topic_profile[k.strip()] = float(v)
                    except ValueError:
                        pass
            i += 2
        else:
            args.append(raw[i]); i += 1
    if len(args) < 2:
        print("usage: seed-cohort <course> <assignment> [n] [curve] [domain] [max_followups] "
              "[--topic-profile 'Topic=mult,...']")
        return
    course, title = args[0], args[1]
    n = int(args[2]) if len(args) > 2 else 10
    curve = args[3] if len(args) > 3 else "bell"
    domain = args[4] if len(args) > 4 else "columbia.demo"
    max_followups = int(args[5]) if len(args) > 5 else 1
    sc.run(course, title, n=n, curve=curve, domain=domain, max_followups=max_followups,
           topic_profile=topic_profile)


def scheduler_tick() -> None:
    """Run one deadline-scheduler tick headless (P-P-4.2 / S-C-3.2 / S-C-3.3).

    The EventBridge Scheduler → ECS RunTask entry point. Does the same work as the
    HTTP /internal/scheduler/tick endpoint, directly against the app DB — no shared
    secret is needed because it runs inside the VPC as a one-off task, not over the
    network. Idempotent; safe to run on any cadence."""
    from datetime import datetime, timezone
    from backend.app import factory
    from backend.app.http_app import _run_scheduler_tick
    settings = load_settings()
    repo = factory.build_repo(settings)
    summary = _run_scheduler_tick(repo, settings, datetime.now(timezone.utc))
    print(f"scheduler-tick: {summary}")


def main() -> None:
    """Dispatch on the first CLI argument."""
    command = sys.argv[1] if len(sys.argv) > 1 else "serve"
    {"serve": serve, "worker": worker, "migrate": migrate,
     "clean": clean, "bootstrap": bootstrap, "smoke": smoke,
     "seed-cohort": seed_cohort, "scheduler-tick": scheduler_tick}.get(command, serve)()


if __name__ == "__main__":
    main()
