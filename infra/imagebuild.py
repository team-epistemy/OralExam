"""Build and push the container image via CodeBuild (no local Docker needed)."""
from __future__ import annotations
import io
import re
import time
import zipfile
import pathlib
from typing import List

from botocore.exceptions import ClientError

from infra import policies

_BUILDSPEC = """version: 0.2
phases:
  pre_build:
    commands:
      - aws ecr get-login-password --region $AWS_DEFAULT_REGION | docker login --username AWS --password-stdin $ECR_URI
  build:
    commands:
      - docker build -t $ECR_URI:latest .
  post_build:
    commands:
      - docker push $ECR_URI:latest
"""

_SOURCE_FILES = ["Dockerfile", "requirements-runtime.txt", "buildspec.yml",
                 "backend", "epistemy_plus"]

# Package trees copied into the image (see Dockerfile COPY lines). Keep in sync.
_PACKAGE_DIRS = ["backend", "epistemy_plus"]


def upload_source(s3, bucket: str, key: str, root: pathlib.Path) -> None:
    """Zip the build context and upload it to S3 for CodeBuild.

    Before upload, verify the context satisfies every `COPY` in the Dockerfile —
    so a missing artifact fails here with a clear message instead of as an opaque
    5-minute CodeBuild failure (the epistemy_plus omission that caused two).
    """
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("buildspec.yml", _BUILDSPEC)
        _add_paths(zf, root)
        names = set(zf.namelist())
    assert_context_satisfies_dockerfile(names, root)
    s3.put_object(Bucket=bucket, Key=key, Body=buf.getvalue())


def _add_paths(zf: zipfile.ZipFile, root: pathlib.Path) -> None:
    """Add Dockerfile, requirements, and the full package trees to the zip."""
    for name in ["Dockerfile", "requirements-runtime.txt"]:
        zf.write(root / name, name)
    for pkg in _PACKAGE_DIRS:
        for path in (root / pkg).rglob("*"):
            if path.is_file() and "__pycache__" not in path.parts:
                zf.write(path, str(path.relative_to(root)))


def dockerfile_copy_sources(root: pathlib.Path) -> List[str]:
    """Every local source path named by a COPY in the Dockerfile (dest dropped).

    Skips `--from=...` stage copies (their source is another image, not the
    build context) and glob patterns (best-effort — can't resolve statically).
    """
    sources: List[str] = []
    for raw in (root / "Dockerfile").read_text().splitlines():
        line = raw.strip()
        if not re.match(r"(?i)^COPY\s", line):
            continue
        toks = [t for t in line.split()[1:] if not t.startswith("--")]
        if "--from=" in line or len(toks) < 2:
            continue  # stage copy, or malformed
        sources.extend(toks[:-1])  # all tokens but the destination
    return sources


def assert_context_satisfies_dockerfile(names: set, root: pathlib.Path) -> None:
    """Raise if any Dockerfile COPY source is absent from the packaged context."""
    missing: List[str] = []
    for src in dockerfile_copy_sources(root):
        if any(c in src for c in "*?["):
            continue  # glob — skip
        local = root / src
        if local.is_dir():
            prefix = src.rstrip("/") + "/"
            if not any(n.startswith(prefix) for n in names):
                missing.append(src + "/")
        elif src not in names:
            missing.append(src)
    if missing:
        raise RuntimeError(
            "CodeBuild context is missing Dockerfile COPY source(s): "
            + ", ".join(missing)
            + " — add them to _PACKAGE_DIRS (dirs) or the named-files list in "
            "infra/imagebuild.py._add_paths.")


def ensure_build_role(iam, name: str, bucket: str) -> str:
    """Create the CodeBuild service role with ECR + S3 + logs permissions."""
    arn = _ensure_role(iam, name)
    iam.put_role_policy(RoleName=name, PolicyName="m3-build-policy",
                        PolicyDocument=policies.codebuild_policy(bucket))
    return arn


def _ensure_role(iam, name: str) -> str:
    """Create the role with the CodeBuild trust policy if absent."""
    try:
        resp = iam.create_role(RoleName=name,
                               AssumeRolePolicyDocument=policies.codebuild_trust())
        return resp["Role"]["Arn"]
    except ClientError:
        return iam.get_role(RoleName=name)["Role"]["Arn"]


def ensure_project(cb, name: str, role_arn: str, ecr_uri: str,
                   bucket: str, key: str, region: str) -> None:
    """Create/update a privileged CodeBuild project sourced from S3."""
    spec = _project_spec(name, role_arn, ecr_uri, bucket, key, region)
    if _project_exists(cb, name):
        cb.update_project(**spec)
    else:
        _create_with_retry(cb, spec)


def _project_exists(cb, name: str) -> bool:
    """True when a CodeBuild project with this name is present."""
    found = cb.batch_get_projects(names=[name]).get("projects", [])
    return bool(found)


def _create_with_retry(cb, spec: dict) -> None:
    """Create the project, retrying while the new IAM role propagates.

    A freshly created service role is not immediately assumable by CodeBuild;
    IAM is eventually consistent, so retry on the assume-role races.
    """
    import time
    for attempt in range(12):
        try:
            cb.create_project(**spec)
            return
        except ClientError as exc:
            if not _is_role_propagation(exc) or attempt == 11:
                raise
            time.sleep(10)


def _is_role_propagation(exc: "ClientError") -> bool:
    """True when the error is the transient new-role-not-assumable-yet race."""
    msg = str(exc)
    return ("not be assumed" in msg
            or "sts:AssumeRole" in msg
            or "service role" in msg)


def _project_spec(name, role_arn, ecr_uri, bucket, key, region) -> dict:
    """Assemble the CodeBuild project definition."""
    return {"name": name, "serviceRole": role_arn,
            "source": {"type": "S3", "location": f"{bucket}/{key}"},
            "artifacts": {"type": "NO_ARTIFACTS"},
            "environment": _build_env(ecr_uri, region)}


def _build_env(ecr_uri: str, region: str) -> dict:
    """Privileged Linux container env with ECR_URI and region vars."""
    return {"type": "LINUX_CONTAINER", "computeType": "BUILD_GENERAL1_SMALL",
            "image": "aws/codebuild/amazonlinux2-x86_64-standard:5.0",
            "privilegedMode": True,
            "environmentVariables": [
                {"name": "ECR_URI", "value": ecr_uri},
                {"name": "AWS_DEFAULT_REGION", "value": region}]}


def run_build(cb, project: str) -> str:
    """Start a build and block until it completes; return the final status."""
    build_id = cb.start_build(projectName=project)["build"]["id"]
    while True:
        build = cb.batch_get_builds(ids=[build_id])["builds"][0]
        if build["buildStatus"] != "IN_PROGRESS":
            return build["buildStatus"]
        time.sleep(10)
