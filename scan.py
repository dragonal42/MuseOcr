"""Prépare des photos de partitions avant leur lecture par Audiveris."""

import argparse
import json
import sys
import warnings
from pathlib import Path

import cv2
import img2pdf
import numpy as np
from PIL import Image, ImageOps
from pillow_heif import register_heif_opener

MAX_PIXELS = 30_000_000
MAX_SIDE = 3508
FORMATS = {"JPEG", "PNG", "WEBP", "HEIF"}
Image.MAX_IMAGE_PIXELS = MAX_PIXELS
warnings.simplefilter("error", Image.DecompressionBombWarning)
register_heif_opener(thumbnails=False)
cv2.setNumThreads(2)


def read_photo(path):
    with Image.open(path) as image:
        if image.format not in FORMATS or min(image.size) < 400:
            raise ValueError("format non pris en charge ou image trop petite (400 pixels minimum par côté)")
        image = ImageOps.exif_transpose(image).convert("L")
        image.thumbnail((MAX_SIDE, MAX_SIDE), Image.Resampling.LANCZOS)
        return np.asarray(image)


def scaled_down(image, longest_side):
    ratio = min(1, longest_side / max(image.shape))
    return cv2.resize(image, None, fx=ratio, fy=ratio, interpolation=cv2.INTER_AREA)


def ordered_corners(points):
    # Le contour peut commencer à n'importe quel sommet et tourner dans les deux sens.
    center = points.mean(axis=0)
    angles = np.arctan2(points[:, 1] - center[1], points[:, 0] - center[0])
    corners = points[np.argsort(angles)]
    start = (corners[:, 0] + corners[:, 1]).argmin()
    return np.roll(corners, -start, axis=0).astype(np.float32)


def page_corners(image):
    small = scaled_down(image, 1200)
    smooth = cv2.GaussianBlur(small, (5, 5), 0)
    edges = cv2.Canny(smooth, 45, 135)
    _, paper = cv2.threshold(smooth, 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (7, 7))
    best = None
    best_area = 0.0
    height, width = small.shape
    for mask in (edges, paper):
        closed = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
        contours, _ = cv2.findContours(closed, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        for contour in sorted(contours, key=cv2.contourArea, reverse=True)[:12]:
            for tolerance in (0.018, 0.028):
                polygon = cv2.approxPolyDP(contour, tolerance * cv2.arcLength(contour, True), True)
                if len(polygon) != 4 or not cv2.isContourConvex(polygon):
                    continue
                area = cv2.contourArea(polygon)
                if not max(best_area, width * height * 0.28) < area < width * height * 0.96:
                    continue
                corners = ordered_corners(polygon.reshape(4, 2))
                sides = np.linalg.norm(corners - np.roll(corners, -1, axis=0), axis=1)
                if min(sides) < min(width, height) * 0.24 or max(sides) / min(sides) > 3.5:
                    continue
                # Le cadre de la photo et les aplats qui le touchent ne sont pas des bords de feuille.
                if ((corners[:, 0] <= 2) | (corners[:, 0] >= width - 3)
                    | (corners[:, 1] <= 2) | (corners[:, 1] >= height - 3)).sum() >= 2:
                    continue
                best, best_area = corners, area
    if best is None:
        return None
    return best * np.array([image.shape[1] / width, image.shape[0] / height], dtype=np.float32)


def rectify(image, corners):
    top_left, top_right, bottom_right, bottom_left = corners
    width = round(max(np.linalg.norm(top_left - top_right), np.linalg.norm(bottom_left - bottom_right)))
    height = round(max(np.linalg.norm(top_left - bottom_left), np.linalg.norm(top_right - bottom_right)))
    destination = np.array([[0, 0], [width - 1, 0], [width - 1, height - 1], [0, height - 1]], dtype=np.float32)
    transform = cv2.getPerspectiveTransform(corners, destination)
    return cv2.warpPerspective(image, transform, (width, height), borderValue=255)


def straighten_staves(image):
    small = scaled_down(image, 1200)
    edges = cv2.Canny(small, 45, 135)
    lines = cv2.HoughLinesP(edges, 1, np.pi / 720, threshold=50,
                            minLineLength=round(small.shape[1] * 0.16), maxLineGap=10)
    if lines is None:
        return image
    x1, y1, x2, y2 = lines.reshape(-1, 4).T
    angles = (np.degrees(np.arctan2(y2 - y1, x2 - x1)) + 90) % 180 - 90
    near_horizontal = angles[np.abs(angles) <= 15]
    if len(near_horizontal) < 5:
        return image
    angle = float(np.median(near_horizontal))
    if abs(angle) < 0.25:
        return image
    height, width = image.shape
    transform = cv2.getRotationMatrix2D((width / 2, height / 2), angle, 1)
    expanded_width = int(np.ceil(width * abs(transform[0, 0]) + height * abs(transform[0, 1])))
    expanded_height = int(np.ceil(height * abs(transform[0, 0]) + width * abs(transform[0, 1])))
    transform[:, 2] += [(expanded_width - width) / 2, (expanded_height - height) / 2]
    return cv2.warpAffine(image, transform, (expanded_width, expanded_height), borderValue=255)


def clean_page(image, mode):
    image = scaled_down(image, MAX_SIDE)
    size = max(11, round(min(image.shape) * 0.022)) | 1
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (size, size))
    background = cv2.morphologyEx(image, cv2.MORPH_CLOSE, kernel)
    background = cv2.GaussianBlur(background, (0, 0), max(2, size / 5))
    normalized = cv2.divide(image, cv2.max(background, 1), scale=255)
    if mode == "bw":
        _, normalized = cv2.threshold(normalized, 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)
    return normalized


def scan_photos(sources, output, mode):
    images = []
    uncropped = []
    for number, source in enumerate(sources, start=1):
        try:
            image = read_photo(source)
        except (OSError, SyntaxError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
            raise ValueError(f"Photo {number} illisible. Utilisez une image JPEG, PNG, WebP ou HEIC de 400 pixels minimum par côté et de 30 mégapixels maximum.") from None
        corners = page_corners(image)
        if corners is None:
            uncropped.append(number)
        else:
            image = rectify(image, corners)
        image = clean_page(straighten_staves(image), mode)
        path = output.with_name(f"scan-{number:02}.png")
        dpi = max(72, round(max(image.shape) * 300 / MAX_SIDE))
        page = Image.fromarray(image)
        if mode == "bw":
            page = page.convert("1", dither=Image.Dither.NONE)
        page.save(path, dpi=(dpi, dpi))
        images.append(str(path))
        print(json.dumps({"page": number, "total": len(sources)}), flush=True)
    with output.open("wb") as pdf:
        img2pdf.convert(*images, outputstream=pdf)
    print(json.dumps({"uncropped": uncropped}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--mode", choices=["gray", "bw"], default="gray")
    parser.add_argument("photos", nargs="+", type=Path)
    args = parser.parse_args()
    try:
        scan_photos(args.photos, args.output, args.mode)
    except ValueError as error:
        print(error, file=sys.stderr)
        sys.exit(2)
