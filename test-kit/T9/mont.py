import sys
from PIL import Image, ImageDraw
out,cols,*fs=sys.argv[1:];cols=int(cols);ims=[Image.open(f).convert("RGB") for f in fs]
w=max(i.width for i in ims);rows=[ims[k:k+cols] for k in range(0,len(ims),cols)];hs=[max(i.height for i in r)+16 for r in rows]
o=Image.new("RGB",(w*cols,sum(hs)),"white");d=ImageDraw.Draw(o);y=0
for ri,r in enumerate(rows):
  for ci,i in enumerate(r): o.paste(i,(ci*w,y+14));d.text((ci*w+2,y),fs[ri*cols+ci].split("/")[-1],fill="red")
  y+=hs[ri]
o.save(out)
