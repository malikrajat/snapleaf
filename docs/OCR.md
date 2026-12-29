# Offline text extraction

Snapleaf can read the text inside a finished selection and keep it editable. The
image never leaves the computer; there is no cloud OCR call and no model download.

## Use it

1. Drag a selection over text, then choose **Extract text** (the scan-text icon) in
   the inline action bar.
2. The result appears in the same overlay in an editable field. Correct any word,
   line break, or character the engine misread before saving or copying.
3. Use **Copy text** for the clipboard, or **Download .txt** to write a UTF-8 text
   file. The panel also lists the language that produced the result.

The OCR panel reads the original pixels from the selected area, not the
annotations drawn on top of it. A rectangle is the best shape for a block of text;
ellipse and lasso selections are clipped against a white background.

## Languages

The **Language** menu lists only the OCR languages installed on this computer.

- **Windows 10/11** uses `Windows.Media.Ocr`. Windows installs OCR with the display
  languages you add under **Settings > Time & language > Language & region**. If a
  language is missing, choose **More languages** in the OCR panel to open that
  settings page, add the language, then reopen the OCR panel.
- **macOS and Linux** use a local [Tesseract](https://tesseract-ocr.github.io/)
  installation and its installed `traineddata` files. Install Tesseract with your
  package manager, then restart Snapleaf.

Windows OCR reads one language at a time. Pick the language that matches the image
when a selection contains non-Latin script or a language other than the system
default.

## Accuracy

Text extraction is tuned for sharp, printed text such as app windows, documents,
and screenshots. It reads at the display's native resolution, keeps line breaks,
and ignores markup. Blurry, heavily stylised, or handwritten text is harder for
every offline engine; use the editable field to fix those results.

## Privacy

The selected crop is written to a temporary PNG for the local engine and deleted
as soon as recognition finishes. Nothing is sent over the network, and the text is
only placed on the clipboard or written to disk when you choose those actions.

## Verification

- Electron E2E (`npm run test:e2e`) selects a region, invokes **Extract text**, and
  verifies the OCR dock resolves to either editable ready text or a clear resolved
  error/empty-result state, with the language selector present; it then closes the
  dock and continues the capture flow.
- Unit tests cover the app's offline file limits and IPC input validation (copy/save
  cap, language tag validation) as part of the security/fuzz suite.
- Manual platform check remains on the QA checklist for a machine with additional
  Windows OCR language packs or a local Tesseract installation on macOS/Linux.
