import argparse
from pathlib import Path

import ncnn
import numpy as np
from PIL import Image


def upscale(source, destination, model_dir):
    model = model_dir / "realesr-animevideov3-x4"
    with Image.open(source) as image:
        pixels = np.asarray(image.convert("RGB"))
    height, width = pixels.shape[:2]
    scale, tile, padding = 4, 256, 24
    result = np.empty((height * scale, width * scale, 3), dtype=np.uint8)
    with ncnn.Net() as network:
        network.opt.use_vulkan_compute = False
        network.opt.num_threads = 4
        if network.load_param(str(model.with_suffix(".param"))) or network.load_model(str(model.with_suffix(".bin"))):
            raise RuntimeError("Impossible de charger le modèle Real-ESRGAN.")
        for top in range(0, height, tile):
            for left in range(0, width, tile):
                bottom, right = min(top + tile, height), min(left + tile, width)
                y, x = max(0, top - padding), max(0, left - padding)
                patch = pixels[y:bottom + padding, x:right + padding]
                tensor = np.ascontiguousarray(patch.transpose(2, 0, 1), dtype=np.float32) / 255
                with network.create_extractor() as extractor:
                    if extractor.input("data", ncnn.Mat(tensor)) != 0:
                        raise RuntimeError("Entrée Real-ESRGAN refusée.")
                    status, enhanced = extractor.extract("output")
                    if status != 0:
                        raise RuntimeError("Échec du calcul Real-ESRGAN sur le processeur.")
                    rgb = enhanced.numpy().transpose(1, 2, 0)
                    offset_y, offset_x = (top - y) * scale, (left - x) * scale
                    cropped = rgb[offset_y:offset_y + (bottom - top) * scale, offset_x:offset_x + (right - left) * scale]
                    result[top * scale:bottom * scale, left * scale:right * scale] = np.rint(np.clip(cropped, 0, 1) * 255).astype(np.uint8)
    Image.fromarray(result).save(destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("model_dir", type=Path)
    args = parser.parse_args()
    upscale(args.source, args.destination, args.model_dir)
