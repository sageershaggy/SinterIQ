"""Narration for one job, sentence by sentence, with exact times. Usage: narrate.py <job folder>
Reads script.json, writes voice.wav and timing.json."""
import json, os, re, sys
import numpy as np, soundfile as sf
from kokoro_onnx import Kokoro

job, models = sys.argv[1], os.environ.get('VOICE_MODELS', '/opt/voice')
script = json.load(open(os.path.join(job, 'script.json'), encoding='utf8'))
# Names the voice gets wrong by itself. The sender's own list always wins.
usual = {'WhatsApp': 'Whatsapp', 'Innovista': 'Inno-vista', 'Al Quoz': 'Al Kooz', 'Deira': 'Dayra', 'Ras Al Khaimah': 'Rahs al Kymah',
         'Jumeirah': 'Joomayra', 'Fujairah': 'Foojyra', '24/7': 'twenty four seven'}
voice, speed, say = script.get('voice', 'af_heart'), 0.95, {**usual, **script.get('say', {})}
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

def level(a):
    """Every sentence is made alone and comes out louder or softer, so all get the same speaking level."""
    loud = a[np.abs(a) > 0.02]
    if not len(loud): return a
    a = a * (0.11 / float(np.sqrt(np.mean(loud ** 2))))
    peak = float(np.abs(a).max())
    a = a * min(1, 0.95 / peak)
    fade = min(240, len(a) // 4); edge = np.linspace(0, 1, fade, dtype=np.float32)
    a[:fade] *= edge; a[-fade:] *= edge[::-1]
    return a

quiet(0.5)
for scene in script['scenes']:
    lines, start = [], t
    for sentence in scene['sentences']:
        text = words.sub(lambda m: say[m.group(0)], sentence) if words else sentence
        text = re.sub(r'\b([A-Z]{2,5})-(?=[a-z])', r'\1 ', text)  # UAE-based is two words, or it is read as one.
        if len(text) > 600:
            sys.exit('A sentence is too long to speak.')
        audio, _ = kokoro.create(text, voice=voice, speed=speed, lang='en-gb' if voice[0] == 'b' else 'en-us')
        audio = level(trim(audio).astype(np.float32))
        lines.append({'text': sentence, 'start': round(t, 3), 'end': round(t + len(audio) / rate, 3)})
        parts.append(audio); t += len(audio) / rate; quiet(0.6 if sentence.rstrip().endswith('?') else 0.34)
    quiet(0.5)
    scenes.append({'name': scene['name'], 'start': round(start, 3), 'end': round(t, 3), 'lines': lines})
quiet(0.55)
scenes[-1]['end'] = round(t, 3); scenes[0]['start'] = 0
sf.write(os.path.join(job, 'voice.wav'), np.concatenate(parts), rate)
json.dump({'length': round(t, 3), 'scenes': scenes}, open(os.path.join(job, 'timing.json'), 'w', encoding='utf8'))
