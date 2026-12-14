# Recovery instructions (handover package, 2026-12-14)

The source code with complete history is on branch `handover/antigravity-2026-12-14` (HEAD `40e85d2`).
This branch holds the package. GitHub rejects files >100 MB, so files >50 MB were split into `*.part-NN`.

## Rebuild split files and verify
```bash
git clone --branch handover/antigravity-2026-12-14-package --single-branch https://github.com/qurankream0987-eng/dinar-pro.git pkg
cd pkg
for first in $(find . -name '*.part-00'); do base="${first%.part-00}"; cat "$base".part-* > "$base"; done
sha256sum -c ORIGINAL-LARGE-FILES.sha256      # the 4 rebuilt large files
sha256sum -c MANIFEST.sha256                  # every original package file
git bundle verify jassimai-consolidated.bundle
git clone jassimai-consolidated.bundle restored && git -C restored log --oneline -1 handover/consolidated   # 40e85d2
```
## Get the source directly
```bash
git clone --branch handover/antigravity-2026-12-14 https://github.com/qurankream0987-eng/dinar-pro.git jassimai
```
Read `HANDOVER.md` first (backlog §15: P0-1 … P0-4).
