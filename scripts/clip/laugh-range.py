"""音声ごとに、0.1 秒おきの「笑い声らしさ」と「話し声らしさ」（0〜1）、音の強さ（2 乗平均）を JSON で出す。

標準入力: {"model": <モデルの保存先>, "files": [<16 kHz・モノラル・16 bit の WAV>, ...]}
モデルは YAMNet（Google、Apache-2.0）。無ければ取得する。
"""
import hashlib
import json
import os
import sys
import urllib.request
import wave

import numpy as np
from ai_edge_litert.interpreter import Interpreter

URL = "https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite"
SHA256 = "4d8b4a53282dc83ef04e3e7dbc4fbc98082e34e44ed798e16c3a0cdd4c584faf"
WINDOW = 15600  # モデルが 1 回に聞く長さ（0.975 秒）
HOP = 1600
LAUGHS = slice(13, 19)  # Laughter, Baby laughter, Giggle, Snicker, Belly laugh, Chuckle
SPEECH = slice(0, 6)  # Speech, Child speech, Conversation, Narration, Babbling, Speech synthesizer

req = json.load(sys.stdin)
if not os.path.exists(req["model"]):
    with urllib.request.urlopen(URL, timeout=60) as res:
        data = res.read()
    if hashlib.sha256(data).hexdigest() != SHA256:
        sys.exit("笑い声のモデルの中身が、想定と違います")
    os.makedirs(os.path.dirname(req["model"]), exist_ok=True)
    with open(f"{req['model']}.tmp", "wb") as f:
        f.write(data)
    os.replace(f"{req['model']}.tmp", req["model"])

model = Interpreter(req["model"])
model.allocate_tensors()
source = model.get_input_details()[0]
result = model.get_output_details()[0]["index"]


def scores(file):
    with wave.open(file) as w:
        pcm = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768
    # i 番目が i * 0.1 秒を中心にした値になるよう、前に半分足す。
    pcm = np.pad(pcm, (WINDOW // 2, WINDOW // 2 + HOP))
    out = {"laugh": [], "speech": [], "power": []}
    for at in range(0, len(pcm) - WINDOW, HOP):
        model.set_tensor(source["index"], pcm[at:at + WINDOW].reshape(source["shape"]))
        model.invoke()
        values = model.get_tensor(result)[0]
        out["laugh"].append(round(float(values[LAUGHS].max()), 4))
        out["speech"].append(round(float(values[SPEECH].max()), 4))
        center = pcm[at + (WINDOW - HOP) // 2:at + (WINDOW + HOP) // 2]
        out["power"].append(float(np.mean(center ** 2)))
    return out


json.dump([scores(f) for f in req["files"]], sys.stdout)
