"""Narration for one script, sentence by sentence, with exact times. Usage: narrate.py <script> <voice> <speed>"""
import json, re, sys, numpy as np, soundfile as sf
from kokoro_onnx import Kokoro
key, voice, speed = sys.argv[1], sys.argv[2], float(sys.argv[3])
say = {'Shahmin': 'Shah-meen'}
k = Kokoro('models/kokoro.onnx', 'models/voices.bin')
rate, parts, t, scenes = 24000, [], 0.0, []
def quiet(s):
    global t
    parts.append(np.zeros(int(s * rate), np.float32)); t += int(s * rate) / rate
def trim(a):
    loud = np.where(np.abs(a) > 0.01)[0]
    return a[max(0, loud[0] - 600): loud[-1] + 1800]
quiet(0.5)
for s in json.load(open('scripts.json', encoding='utf8'))[key]['scenes']:
    lines, start = [], t
    for sentence in re.split(r'(?<=[.?!])\s+', s['voice']):
        text = sentence
        for a, b in say.items(): text = text.replace(a, b)
        a, _ = k.create(text, voice=voice, speed=speed, lang='en-gb' if voice[0] == 'b' else 'en-us')
        a = trim(a); lines.append({'text': sentence, 'start': round(t, 3), 'end': round(t + len(a) / rate, 3)})
        parts.append(a.astype(np.float32)); t += len(a) / rate; quiet(0.34)
    quiet(0.5)
    scenes.append({'name': s['name'], 'start': round(start, 3), 'end': round(t, 3), 'lines': lines})
quiet(0.55); scenes[-1]['end'] = round(t, 3); scenes[0]['start'] = 0
sf.write(f'build-{key}.wav', np.concatenate(parts), rate)
json.dump({'length': round(t, 3), 'scenes': scenes}, open(f'timing-{key}.json', 'w', encoding='utf8'), indent=1)
print(key, voice, round(t, 1), 's', [(round(s['start'], 1), round(s['end'], 1)) for s in scenes])
