#!/usr/bin/env python3
"""Export a released floorplan D-FINE safetensors checkpoint to ONNX.

Uses the exact upstream YAMLConfig + deploy postprocessor and a fixed 640px
network input with a dynamic batch dimension. The floorplan pipeline still
tiles pages at 1920px before resizing each tile to config.json input_size.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import torch
from safetensors.torch import load_file


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dfine-root", type=Path, required=True)
    parser.add_argument("--model-dir", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()

    model_dir = args.model_dir.resolve()
    output = args.output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    meta = json.loads((model_dir / "config.json").read_text())
    input_size = int(meta["input_size"])

    sys.path.insert(0, str(args.dfine_root.resolve()))
    from src.core import YAMLConfig

    cfg = YAMLConfig(str(model_dir / "config.yml"))
    state = load_file(str(model_dir / "model.safetensors"), device="cpu")
    cfg.model.load_state_dict(state, strict=True)

    class Detector(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.model = cfg.model.deploy()
            self.postprocessor = cfg.postprocessor.deploy()

        def forward(self, images, orig_sizes):
            return self.postprocessor(self.model(images), orig_sizes)

    detector = Detector().cpu().eval()
    sample = torch.rand(1, 3, input_size, input_size, dtype=torch.float32)
    sizes = torch.tensor([[input_size, input_size]], dtype=torch.float32)

    # The TorchScript exporter is intentional: current PyTorch dynamo export
    # can fail on D-FINE's aten._is_all_true path.
    with torch.no_grad():
        torch.onnx.export(
            detector,
            (sample, sizes),
            str(output),
            input_names=["images", "orig_target_sizes"],
            output_names=["labels", "boxes", "scores"],
            dynamic_axes={
                "images": {0: "batch"},
                "orig_target_sizes": {0: "batch"},
                "labels": {0: "batch"},
                "boxes": {0: "batch"},
                "scores": {0: "batch"},
            },
            opset_version=18,
            do_constant_folding=True,
            dynamo=False,
        )

    import onnx
    import onnxruntime as ort

    graph = onnx.load(str(output))
    onnx.checker.check_model(graph)
    session = ort.InferenceSession(str(output), providers=["CPUExecutionProvider"])
    outputs = session.run(
        None,
        {
            "images": sample.numpy(),
            "orig_target_sizes": sizes.numpy(),
        },
    )
    if len(outputs) != 3 or outputs[0].shape[0] != 1:
        raise RuntimeError(f"Unexpected ONNX outputs: {[x.shape for x in outputs]}")
    print(f"ONNX OK: {output} ({output.stat().st_size / 1024 / 1024:.1f} MiB)")
    print(f"Outputs: {[tuple(x.shape) for x in outputs]}")


if __name__ == "__main__":
    main()
