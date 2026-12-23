"""Narration for one job, sentence by sentence, with exact times. Usage: narrate.py <job folder>
Reads script.json, writes voice.wav and timing.json."""
import json, os, re, sys
import numpy as np, soundfile as sf
from kokoro_onnx import Kokoro

job, models = sys.argv[1], os.environ.get('VOICE_MODELS', '/opt/voice')
script = json.load(open(os.path.join(job, 'script.json'), encoding='utf8'))
voice, speed, say = script.get('voice', 'af_heart'), 0.95, script.get('say', {})
kokoro = Kokoro(os.path.join(models, 'kokoro.onnx'), os.path.join(models, 'voices.bin'))
rate, parts, t, scenes = 24000, [], 0.0, []

# One pass, so a replacement is never replaced again.
words = re.compile('|'.join(r'\b' + re.escape(w) + r'\b' for w in sorted(say, key=len, reverse=True))) if say else None

def quiet(seconds):
    global t
    n = int(seconds * rate)
    parts.append(np.zeros(n, np.float32)); t += n / rate

def trim(a):
    loud = np.where(np.abs(a) > 0.01)[0]
    return a[max(0, loud[0] - 600): loud[-1] + 1800] if len(loud) else a

quiet(0.5)
for scene in script['scenes']:
    lines, start = [], t
    for sentence in scene['sentences']:
        text = words.sub(lambda m: say[m.group(0)], sentence) if words else sentence
        if len(text) > 600:
            sys.exit('A sentence is too long to speak.')
        audio, _ = kokoro.create(text, voice=voice, speed=speed, lang='en-gb' if voice[0] == 'b' else 'en-us')
        audio = trim(audio).astype(np.float32)
        lines.append({'text': sentence, 'start': round(t, 3), 'end': round(t + len(audio) / rate, 3)})
        parts.append(audio); t += len(audio) / rate; quiet(0.34)
    quiet(0.5)
    scenes.append({'name': scene['name'], 'start': round(start, 3), 'end': round(t, 3), 'lines': lines})
quiet(0.55)
scenes[-1]['end'] = round(t, 3); scenes[0]['start'] = 0
sf.write(os.path.join(job, 'voice.wav'), np.concatenate(parts), rate)
json.dump({'length': round(t, 3), 'scenes': scenes}, open(os.path.join(job, 'timing.json'), 'w', encoding='utf8'))
