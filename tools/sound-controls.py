"""Build a compact cockpit sprite using the existing Apex preview edits."""
from pathlib import Path
import csv, json, subprocess, array, math
root = Path(__file__).resolve().parents[1] / 'worker/public'
rate = 48000
with (root/'listen/coverage.csv').open(encoding='utf-8-sig') as f:
    rows = {x['id']:x for x in csv.DictReader(f)}
audio = array.array('h')
index = {}
# Crop at the first mechanical movement. Keep the release tail, one detent at a time.
for name, source, ms in [('button','button',68),('thumb','switch',43),('rotary','dial',85),
    ('paddle','paddle',90),('glove','glove',260),('belt','belt',207),('release','buckle',108),
    ('visor','visordown',109),('raise','visorup',109),('radio','radioin',96),('drink','pump',510)]:
    row = rows['s_'+source+'_1' if source!='pump' else 'l_pump_a']
    file = root/'listen/banks'/(row['bank']+'.mp3')
    assert file.stat().st_size==int(row['bytes'])
    raw = subprocess.check_output(['ffmpeg','-v','error','-threads','1','-i',str(file),'-ac','1','-ar',str(rate),'-f','s16le','-'])
    start = int(row['start'])
    data = array.array('h', raw)[start:start+int(row['frames'])]
    peak = max(map(abs,data))
    a = max(0,next(i for i,v in enumerate(data) if abs(v)>.10*peak)-90)
    cut = data[a:a+ms*48]
    scale = 26500/max(map(abs,cut))
    pad = [0]*1536
    audio.extend(pad)
    index[name] = [len(audio),len(cut)]
    audio.extend(int(x*scale*min(1,i/36,(len(cut)-1-i)/460)) for i,x in enumerate(cut))
audio.extend(pad)
target = root/'sound-controls'
target.mkdir(exist_ok=True)
subprocess.run(['ffmpeg','-v','error','-y','-threads','1','-ar',str(rate),'-ac','1','-f','s16le','-i','-',
                '-codec:a','libmp3lame','-b:a','160k',str(target/'wheel.mp3')],input=audio.tobytes(),check=True)
print(json.dumps(index))
