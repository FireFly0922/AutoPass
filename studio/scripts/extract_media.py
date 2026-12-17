"""Prepare courseware and handwritten-data images for the AI report step.

Usage:
  python extract_media.py source <pdf-or-pptx> <output-dir>
  python extract_media.py normalize <image> <output-path> [max-dimension]

`source` writes slide page images (PDF) or extracted slide text + embedded
images (PPTX) under <output-dir>/assets and prints one JSON object.
"""
from __future__ import annotations

import hashlib
import io
import json
import sys
import warnings
from pathlib import Path

warnings.filterwarnings("ignore")

from PIL import Image, ImageOps  # noqa: E402


def normalize_image(src: Path, dst: Path, max_dim: int = 1800) -> dict:
    image = Image.open(src)
    image = ImageOps.exif_transpose(image)
    if image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info):
        image = image.convert("RGBA")
        background = Image.new("RGB", image.size, (255, 255, 255))
        background.paste(image, mask=image.getchannel("A"))
        image = background
    else:
        image = image.convert("RGB")
    image.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
    dst.parent.mkdir(parents=True, exist_ok=True)
    image.save(dst, "JPEG", quality=86, optimize=True)
    return {"path": str(dst), "width": image.width, "height": image.height}


def pdf_source(source: Path, out_dir: Path) -> dict:
    import fitz

    assets = out_dir / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    doc = fitz.open(source)
    pages = []
    text_pages = []
    max_pages = 60
    for index in range(min(len(doc), max_pages)):
        page = doc[index]
        zoom = 1200 / max(1.0, page.rect.width)
        zoom = min(max(zoom, 1.0), 2.2)
        pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
        image = Image.open(io.BytesIO(pix.tobytes("png"))).convert("RGB")
        image.thumbnail((1400, 1400), Image.Resampling.LANCZOS)
        dst = assets / f"slide-{index + 1:02d}.jpg"
        image.save(dst, "JPEG", quality=80, optimize=True)
        pages.append({"index": index + 1, "path": str(dst), "width": image.width, "height": image.height})
        text = (page.get_text() or "").strip()
        if text:
            text_pages.append({"index": index + 1, "text": text})
    return {
        "kind": "pdf",
        "pageCount": len(doc),
        "includedPages": len(pages),
        "truncated": len(doc) > max_pages,
        "pages": pages,
        "textPages": text_pages,
    }


def _shape_texts(shape) -> list[str]:
    texts = []
    try:
        if getattr(shape, "has_text_frame", False):
            value = (shape.text_frame.text or "").strip()
            if value:
                texts.append(value)
    except Exception:
        pass
    try:
        if getattr(shape, "has_table", False):
            for row in shape.table.rows:
                cells = [cell.text.replace("\n", " ").strip() for cell in row.cells]
                if any(cells):
                    texts.append(" | ".join(cells))
    except Exception:
        pass
    return texts


def _walk_shapes(shapes):
    try:
        from pptx.enum.shapes import MSO_SHAPE_TYPE
    except Exception:
        MSO_SHAPE_TYPE = None
    for shape in shapes:
        yield shape
        try:
            is_group = MSO_SHAPE_TYPE is not None and shape.shape_type == MSO_SHAPE_TYPE.GROUP
        except Exception:
            is_group = False
        if is_group:
            try:
                yield from _walk_shapes(shape.shapes)
            except Exception:
                pass


def _save_pptx_image(blob: bytes, dst: Path) -> dict | None:
    try:
        image = Image.open(io.BytesIO(blob))
        image = ImageOps.exif_transpose(image)
        if image.width < 80 and image.height < 80:
            return None
        if image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info):
            image = image.convert("RGBA")
            background = Image.new("RGB", image.size, (255, 255, 255))
            background.paste(image, mask=image.getchannel("A"))
            image = background
        else:
            image = image.convert("RGB")
        image.thumbnail((1500, 1500), Image.Resampling.LANCZOS)
        dst.parent.mkdir(parents=True, exist_ok=True)
        image.save(dst, "JPEG", quality=80, optimize=True)
        return {"path": str(dst), "width": image.width, "height": image.height}
    except Exception:
        return None


def pptx_source(source: Path, out_dir: Path) -> dict:
    from pptx import Presentation

    assets = out_dir / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    prs = Presentation(str(source))
    slides = []
    seen = set()
    image_count = 0
    max_images = 45

    for slide_index, slide in enumerate(prs.slides, start=1):
        texts = []
        images = []
        for shape in _walk_shapes(slide.shapes):
            texts.extend(_shape_texts(shape))
            try:
                picture = shape.image if hasattr(shape, "image") else None
            except Exception:
                picture = None
            if picture is None or image_count >= max_images:
                continue
            blob = picture.blob
            digest = hashlib.sha1(blob).hexdigest()
            if digest in seen:
                continue
            seen.add(digest)
            dst = assets / f"slide-{slide_index:02d}-img-{len(images) + 1:02d}.jpg"
            saved = _save_pptx_image(blob, dst)
            if saved:
                saved["index"] = len(images) + 1
                images.append(saved)
                image_count += 1
        slides.append(
            {
                "index": slide_index,
                "text": "\n".join(texts).strip(),
                "images": images,
            }
        )
    return {
        "kind": "pptx",
        "pageCount": len(prs.slides),
        "imageCount": image_count,
        "slides": slides,
    }


def main() -> None:
    if len(sys.argv) < 4:
        raise SystemExit("usage: extract_media.py source <pdf-or-pptx> <out-dir> | normalize <image> <out> [max-dim]")
    command = sys.argv[1]
    if command == "normalize":
        max_dim = int(sys.argv[4]) if len(sys.argv) > 4 else 1800
        result = normalize_image(Path(sys.argv[2]), Path(sys.argv[3]), max_dim=max_dim)
        print(json.dumps(result, ensure_ascii=False))
        return
    if command != "source":
        raise SystemExit("unknown command")
    source = Path(sys.argv[2])
    out_dir = Path(sys.argv[3])
    out_dir.mkdir(parents=True, exist_ok=True)
    ext = source.suffix.lower()
    if ext == ".pdf":
        result = pdf_source(source, out_dir)
    elif ext == ".pptx":
        result = pptx_source(source, out_dir)
    else:
        raise SystemExit("source must be a PDF or PPTX file")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
