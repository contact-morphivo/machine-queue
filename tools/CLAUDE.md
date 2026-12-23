# Local checks

Keep measurements reproducible on macOS and Git Bash on Windows. The gate examines staged
content. Put disposable reports under `.quality/` and versioned measurements in `docs/`.
Test the ratchet with passing and failing fixtures. Update QUALITY.md when changing a measure.
Test runs must end every process they start. `reaper.py` enforces it through the run marker.
