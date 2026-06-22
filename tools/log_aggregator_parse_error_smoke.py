#!/usr/bin/env python3
"""Smoke coverage for sanitized log parse-error reports."""

import json
import subprocess
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / "tools" / "log_aggregator.py"


def main() -> int:
    with tempfile.TemporaryDirectory() as tempdir:
        temp = Path(tempdir)
        input_log = temp / "sample.log"
        output_report = temp / "report.json"
        parse_errors = temp / "parse-errors.json"
        secret_value = "sk_test_1234567890abcdefghijklmnopqrstuvwxyz"

        input_log.write_text(
            "\n".join([
                '{"timestamp":1782086400,"level":"info","service":"api","message":"ok"}',
                '{"timestamp":"2026-06-22T00:01:00","token":"' + secret_value + '"',
                '["not", "an", "object"]',
                "2026-06-22 00:02:00 ERROR [api] fallback text log",
            ])
            + "\n"
        )

        subprocess.run(
            [
                sys.executable,
                str(TOOL),
                "--input",
                str(input_log),
                "--output",
                str(output_report),
                "--parse-error-report",
                str(parse_errors),
            ],
            cwd=str(ROOT),
            check=True,
            capture_output=True,
            text=True,
        )

        report = json.loads(parse_errors.read_text())
        failures = report["failures"]

        assert report["total_failures"] == 2
        assert report["by_parser"] == {"json": 2}
        assert {failure["line_number"] for failure in failures} == {2, 3}
        assert all(failure["file_path"] == str(input_log) for failure in failures)
        assert all("parser_type" in failure for failure in failures)

        encoded = json.dumps(report)
        assert secret_value not in encoded
        assert "timestamp" not in encoded
        assert "fallback text log" not in encoded

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
