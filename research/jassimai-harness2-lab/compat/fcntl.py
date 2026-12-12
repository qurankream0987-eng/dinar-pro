"""A `fcntl` stand-in for Windows, so the official Harness² code runs unmodified here.

Why this file exists
--------------------
`harness2/core/schedule.py::_write_summary` takes an advisory `flock` on the run summary before it
merges a task record. `fcntl` is POSIX-only, so on Windows the import raises
`ModuleNotFoundError: No module named 'fcntl'` and every task fails before it starts. That is a
real compatibility finding, recorded in docs/03-feasibility-and-security.md.

What it does
------------
`flock` is a no-op. That is correct only for one writer at a time, which is the case here: this
lab runs a single process and writes one summary. It provides no mutual exclusion and must never
be used where two processes write the same summary.

Where it is used
----------------
It is added to `PYTHONPATH` by `scripts/lab-env.sh`. The vendored Harness² source is not patched:
`git -C vendor/harness2 status` stays clean.
"""

LOCK_SH = 1
LOCK_EX = 2
LOCK_NB = 4
LOCK_UN = 8


def flock(fd, operation):  # noqa: ARG001 - signature is the POSIX one on purpose
    """Advisory lock request; a no-op in this single-process lab."""
    return None
