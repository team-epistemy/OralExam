"""The CodeBuild context must satisfy every Dockerfile COPY (deploy-safety).

Two production CodeBuild failures came from the context missing the
epistemy_plus package while the Dockerfile COPYed it. These tests lock the
packager to the Dockerfile so that class of bug fails locally, fast.
"""
import io
import pathlib
import zipfile

import pytest

from infra import imagebuild

ROOT = pathlib.Path(__file__).resolve().parent.parent


def _context_names() -> set:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        imagebuild._add_paths(zf, ROOT)
        return set(zf.namelist())


def test_context_satisfies_every_dockerfile_copy():
    # The real repo context must cover every COPY source — no exceptions raised.
    imagebuild.assert_context_satisfies_dockerfile(_context_names(), ROOT)


def test_copy_sources_parsed_from_dockerfile():
    srcs = imagebuild.dockerfile_copy_sources(ROOT)
    assert "backend" in srcs
    assert "epistemy_plus" in srcs
    assert "requirements-runtime.txt" in srcs


def test_epistemy_plus_and_its_migration_are_packaged():
    names = _context_names()
    assert any(n.startswith("epistemy_plus/") for n in names)
    assert "epistemy_plus/api.py" in names
    assert any("migration_epx_001" in n for n in names)


def test_guard_raises_when_a_copy_source_is_absent():
    # Simulate a Dockerfile that COPYs a dir we did not package.
    names = {"Dockerfile", "backend/app/main.py"}
    with pytest.raises(RuntimeError, match="missing Dockerfile COPY"):
        # Point the guard at the real Dockerfile but a deliberately-incomplete
        # name set (backend present, epistemy_plus absent).
        imagebuild.assert_context_satisfies_dockerfile(names, ROOT)
