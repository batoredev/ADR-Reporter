# The pack helper (ml/detector/serve.py). The PyTorch image already has torch, torchvision and Pillow.
FROM pytorch/pytorch:2.8.0-cuda12.8-cudnn9-runtime
WORKDIR /app
# The text check: RapidOCR brings its own models in the package, so nothing is downloaded when it runs.
RUN pip install --no-cache-dir rapidocr==3.10.1 onnxruntime==1.32.0
COPY serve.py .
EXPOSE 11500
