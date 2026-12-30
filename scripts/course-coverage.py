#!/usr/bin/env python3
"""Report approved course-topic coverage for each seeded role (T4-4).

Usage:
    python scripts/course-coverage.py
    python scripts/course-coverage.py --check
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_ROLES_DIR = REPO_ROOT / "db" / "seeds" / "roles"
DEFAULT_COURSES_DIR = REPO_ROOT / "db" / "seeds" / "courses"


def read_json_object(path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict):
        raise ValueError(f"Expected a JSON object in {path}")
    return data


def load_roles(roles_dir: Path) -> list[dict[str, Any]]:
    if not roles_dir.is_dir():
        raise FileNotFoundError(f"Roles directory not found: {roles_dir}")
    paths = sorted(roles_dir.glob("*.json"))
    if not paths:
        raise FileNotFoundError(f"No role JSON files found in: {roles_dir}")

    roles: list[dict[str, Any]] = []
    for path in paths:
        data = read_json_object(path)
        role_name = str(data.get("role") or path.stem).strip()
        raw_skills = data.get("skills")
        if not isinstance(raw_skills, list):
            raise ValueError(f"Expected 'skills' list in {path}")

        skills: list[dict[str, Any]] = []
        for entry in raw_skills:
            if not isinstance(entry, dict) or not entry.get("skill_key"):
                raise ValueError(f"Invalid skill entry in {path}: {entry!r}")
            skills.append(
                {
                    "skill_key": str(entry["skill_key"]).strip(),
                    "target_level": int(entry.get("target_level", 0)),
                    "importance": int(entry.get("importance", 0)),
                    "stage": int(entry.get("stage", 0)),
                }
            )

        skills.sort(key=lambda s: (s["stage"], -s["importance"], s["skill_key"]))
        roles.append({"file": path.name, "role": role_name, "skills": skills})

    roles.sort(key=lambda r: r["role"].lower())
    return roles


def load_approved_courses(
    courses_dir: Path,
) -> tuple[list[dict[str, Any]], list[tuple[str, str]]]:
    if not courses_dir.is_dir():
        raise FileNotFoundError(f"Courses directory not found: {courses_dir}")

    approved: list[dict[str, Any]] = []
    skipped: list[tuple[str, str]] = []

    for path in sorted(courses_dir.glob("*.json")):
        data = read_json_object(path)
        raw_status = data.get("status")
        status = str(raw_status).strip() if raw_status is not None else "missing"
        if status.lower() != "approved":
            skipped.append((path.name, status or "missing"))
            continue

        raw_topics = data.get("topics")
        if not isinstance(raw_topics, list):
            raise ValueError(f"Expected 'topics' list in approved course {path}")

        topics: list[dict[str, Any]] = []
        for entry in raw_topics:
            if not isinstance(entry, dict):
                raise ValueError(f"Invalid topic entry in {path}: {entry!r}")
            skill_key = str(entry.get("skillKey", "")).strip()
            topic_key = str(entry.get("topicKey", "")).strip()
            title = str(entry.get("title", "")).strip()
            level = int(entry.get("level", 0))
            if not skill_key:
                raise ValueError(f"Missing 'skillKey' in {path}: {entry!r}")
            topics.append(
                {
                    "topic_key": topic_key,
                    "title": title,
                    "skill_key": skill_key,
                    "level": level,
                    "course": str(data.get("slug") or path.stem).strip(),
                }
            )

        approved.append(
            {
                "file": path.name,
                "slug": str(data.get("slug") or path.stem).strip(),
                "title": str(data.get("title") or path.stem).strip(),
                "topics": topics,
            }
        )

    return approved, skipped


def build_coverage(roles_dir: Path, courses_dir: Path) -> dict[str, Any]:
    roles = load_roles(roles_dir)
    approved_courses, skipped_courses = load_approved_courses(courses_dir)

    skill_roles: dict[str, list[str]] = defaultdict(list)
    for role in roles:
        seen_in_role: set[str] = set()
        for skill in role["skills"]:
            key = skill["skill_key"]
            if key not in seen_in_role:
                skill_roles[key].append(role["role"])
                seen_in_role.add(key)

    topics_by_skill_level: dict[str, Counter[int]] = defaultdict(Counter)
    topics_by_skill: dict[str, list[dict[str, Any]]] = defaultdict(list)
    observed_levels: set[int] = {1, 2, 3}
    all_topics: list[dict[str, Any]] = []

    for course in approved_courses:
        for topic in course["topics"]:
            skill_key = topic["skill_key"]
            level = topic["level"]
            topics_by_skill_level[skill_key][level] += 1
            topics_by_skill[skill_key].append(topic)
            observed_levels.add(level)
            all_topics.append(topic)

    levels = sorted(observed_levels)
    shared_skills = {
        key: names for key, names in skill_roles.items() if len(names) > 1
    }

    role_reports: list[dict[str, Any]] = []
    for role in roles:
        rows: list[dict[str, Any]] = []
        for skill in role["skills"]:
            key = skill["skill_key"]
            level_counts = {lvl: topics_by_skill_level[key].get(lvl, 0) for lvl in levels}
            total = sum(level_counts.values())
            shared_count = len(skill_roles.get(key, []))
            rows.append(
                {
                    "stage": skill["stage"],
                    "skill_key": key,
                    "target_level": skill["target_level"],
                    "level_counts": level_counts,
                    "total_topics": total,
                    "source": "course" if total > 0 else "AI",
                    "shared": shared_count > 1,
                    "role_count": shared_count,
                }
            )
        role_reports.append({"role": role["role"], "file": role["file"], "rows": rows})

    shared_topics_count = sum(
        1 for topic in all_topics if topic["skill_key"] in shared_skills
    )
    unmapped_topics_count = sum(
        1 for topic in all_topics if topic["skill_key"] not in skill_roles
    )

    return {
        "levels": levels,
        "role_reports": role_reports,
        "approved_courses": approved_courses,
        "skipped_courses": skipped_courses,
        "shared_skills": shared_skills,
        "topics_by_skill": dict(topics_by_skill),
        "total_topics": len(all_topics),
        "shared_topics_count": shared_topics_count,
        "unmapped_topics_count": unmapped_topics_count,
    }


def format_table(headers: list[str], rows: list[list[str]], align_right: set[int]) -> str:
    widths = [len(h) for h in headers]
    for row in rows:
        for idx, cell in enumerate(row):
            widths[idx] = max(widths[idx], len(cell))

    def fmt_row(cells: list[str]) -> str:
        parts = []
        for idx, cell in enumerate(cells):
            if idx in align_right:
                parts.append(cell.rjust(widths[idx]))
            else:
                parts.append(cell.ljust(widths[idx]))
        return "| " + " | ".join(parts) + " |"

    sep = "+-" + "-+-".join("-" * w for w in widths) + "-+"
    lines = [sep, fmt_row(headers), sep]
    for row in rows:
        lines.append(fmt_row(row))
    lines.append(sep)
    return "\n".join(lines)


def format_report(coverage: dict[str, Any]) -> str:
    levels: list[int] = coverage["levels"]
    headers = (
        ["Stage", "Skill", "Target"]
        + [f"L{lvl}" for lvl in levels]
        + ["Total", "Source", "Topics"]
    )
    right_cols = {0, 2, *range(3, 3 + len(levels) + 1)}

    blocks: list[str] = [
        "Course Coverage Report (approved course seeds only)",
        "Source is 'course' when >= 1 approved topic exists for the skill, else 'AI'.",
        "Topics column marks skills used by 2+ roles as 'shared (N roles)'.",
        "",
    ]

    for report in coverage["role_reports"]:
        blocks.append(f"=== {report['role']} ({report['file']}) ===")
        table_rows: list[list[str]] = []
        for row in report["rows"]:
            shared_label = f"shared ({row['role_count']} roles)" if row["shared"] else "-"
            table_rows.append(
                [
                    str(row["stage"]),
                    row["skill_key"],
                    str(row["target_level"]),
                    *[str(row["level_counts"][lvl]) for lvl in levels],
                    str(row["total_topics"]),
                    row["source"],
                    shared_label,
                ]
            )
        blocks.append(format_table(headers, table_rows, right_cols))
        blocks.append("")

    approved_count = len(coverage["approved_courses"])
    skipped: list[tuple[str, str]] = coverage["skipped_courses"]
    shared_skills: dict[str, list[str]] = coverage["shared_skills"]
    topics_by_skill: dict[str, list[dict[str, Any]]] = coverage["topics_by_skill"]

    blocks.append("=== Summary ===")
    blocks.append(f"Roles analyzed: {len(coverage['role_reports'])}")
    blocks.append(f"Approved course files loaded: {approved_count}")
    blocks.append(f"Non-approved course files skipped: {len(skipped)}")
    for fname, status in skipped:
        blocks.append(f"  - skipped {fname} (status={status})")
    blocks.append(f"Approved topics total: {coverage['total_topics']}")
    blocks.append(
        f"Approved topics marked shared (multi-role skill): {coverage['shared_topics_count']}"
    )
    if coverage["unmapped_topics_count"]:
        blocks.append(
            f"Approved topics with skill not listed in any role: {coverage['unmapped_topics_count']}"
        )

    shared_with_topics = sorted(
        k for k in shared_skills if topics_by_skill.get(k)
    )
    if shared_with_topics:
        blocks.append("")
        blocks.append("Shared approved course topics by skill:")
        for skill_key in shared_with_topics:
            topic_count = len(topics_by_skill[skill_key])
            roles_list = ", ".join(shared_skills[skill_key])
            blocks.append(f"  - {skill_key}: {topic_count} topic(s) [shared: {roles_list}]")

    return "\n".join(blocks)


def run_self_check() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        roles_dir = root / "roles"
        courses_dir = root / "courses"
        roles_dir.mkdir()
        courses_dir.mkdir()

        # Intentionally unsorted stages to verify stage ordering.
        (roles_dir / "role-a.json").write_text(
            json.dumps(
                {
                    "role": "Role A",
                    "skills": [
                        {"skill_key": "linux_cli", "target_level": 2, "importance": 2, "stage": 2},
                        {"skill_key": "python", "target_level": 3, "importance": 3, "stage": 1},
                    ],
                }
            ),
            encoding="utf-8",
        )
        (roles_dir / "role-b.json").write_text(
            json.dumps(
                {
                    "role": "Role B",
                    "skills": [
                        {"skill_key": "model_deployment", "target_level": 1, "importance": 1, "stage": 2},
                        {"skill_key": "python", "target_level": 2, "importance": 3, "stage": 1},
                        {"skill_key": "sql", "target_level": 2, "importance": 2, "stage": 1},
                    ],
                }
            ),
            encoding="utf-8",
        )

        # Approved course: covers python (L1, L2) and linux_cli (L1).
        (courses_dir / "approved.json").write_text(
            json.dumps(
                {
                    "slug": "approved-course",
                    "title": "Approved Course",
                    "status": "approved",
                    "topics": [
                        {"topicKey": "python.basics", "title": "Basics", "skillKey": "python", "level": 1},
                        {"topicKey": "python.oop", "title": "OOP", "skillKey": "python", "level": 2},
                        {"topicKey": "linux_cli.nav", "title": "Nav", "skillKey": "linux_cli", "level": 1},
                    ],
                }
            ),
            encoding="utf-8",
        )
        # Non-approved courses must be ignored.
        (courses_dir / "draft.json").write_text(
            json.dumps(
                {
                    "slug": "draft-course",
                    "title": "Draft Course",
                    "status": "draft",
                    "topics": [
                        {"topicKey": "sql.intro", "title": "SQL Intro", "skillKey": "sql", "level": 1},
                        {"topicKey": "deploy.intro", "title": "Deploy", "skillKey": "model_deployment", "level": 1},
                    ],
                }
            ),
            encoding="utf-8",
        )
        (courses_dir / "review.json").write_text(
            json.dumps(
                {
                    "slug": "pending-course",
                    "title": "Pending Course",
                    "status": "needs_review",
                    "topics": [
                        {"topicKey": "sql.joins", "title": "SQL Joins", "skillKey": "sql", "level": 2},
                    ],
                }
            ),
            encoding="utf-8",
        )

        cov = build_coverage(roles_dir, courses_dir)
        assert len(cov["role_reports"]) == 2, "expected 2 roles"
        assert len(cov["approved_courses"]) == 1, "expected only 1 approved course"
        assert len(cov["skipped_courses"]) == 2, "expected 2 skipped courses"
        assert cov["total_topics"] == 3, "expected 3 approved topics"
        assert cov["shared_topics_count"] == 2, "expected 2 shared python topics"

        role_a_rows = cov["role_reports"][0]["rows"]
        assert [r["skill_key"] for r in role_a_rows] == ["python", "linux_cli"], "stage sort failed"
        assert role_a_rows[0]["level_counts"] == {1: 1, 2: 1, 3: 0}
        assert role_a_rows[0]["source"] == "course"
        assert role_a_rows[0]["shared"] is True
        assert role_a_rows[1]["source"] == "course"
        assert role_a_rows[1]["shared"] is False

        role_b_rows = {r["skill_key"]: r for r in cov["role_reports"][1]["rows"]}
        assert role_b_rows["sql"]["source"] == "AI", "draft/pending topics leaked into sql"
        assert role_b_rows["sql"]["total_topics"] == 0
        assert role_b_rows["model_deployment"]["source"] == "AI", "draft topics leaked"

        rendered = format_report(cov)
        assert "Role A" in rendered and "Role B" in rendered
        assert "shared (2 roles)" in rendered
        assert "skipped draft.json (status=draft)" in rendered
        assert "skipped review.json (status=needs_review)" in rendered

    # Smoke check against real repository seed files.
    real_cov = build_coverage(DEFAULT_ROLES_DIR, DEFAULT_COURSES_DIR)
    assert len(real_cov["role_reports"]) >= 1, "no roles found in db/seeds/roles"
    format_report(real_cov)
    print(
        f"CHECK PASSED: synthetic fixtures OK; real seeds loaded "
        f"{len(real_cov['role_reports'])} role(s), "
        f"{len(real_cov['approved_courses'])} approved course(s), "
        f"{len(real_cov['skipped_courses'])} skipped."
    )


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Print approved course-topic coverage for each seeded role."
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Run self-checks against synthetic fixtures and real seed files.",
    )
    args = parser.parse_args()

    try:
        if args.check:
            run_self_check()
            return 0
        coverage = build_coverage(DEFAULT_ROLES_DIR, DEFAULT_COURSES_DIR)
        print(format_report(coverage))
        return 0
    except Exception as exc:  # pragma: no cover - CLI error path
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())