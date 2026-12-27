# montage.py out.png x y w h scale file... : stacks the same crop of several screenshots
import sys; from PIL import Image, ImageDraw
D="/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/test-record/shots/T4/"
o,x,y,w,h,s,*fs=sys.argv[1:]; x,y,w,h=map(int,(x,y,w,h)); s=float(s); cols=2 if len(fs)>3 else 1
ims=[]
for f in fs:
    im=Image.open(D+f+".png").convert("RGB"); im=im.crop((x,y,x+w,y+h)) if w else im
    im=im.resize((int(im.width*s),int(im.height*s)),Image.LANCZOS); c=Image.new("RGB",(im.width,im.height+18),"#222"); ImageDraw.Draw(c).text((4,3),f,fill="white"); c.paste(im,(0,18)); ims.append(c)
rows=[ims[i:i+cols] for i in range(0,len(ims),cols)]; W=max(sum(i.width+6 for i in r) for r in rows); H=sum(max(i.height for i in r)+6 for r in rows)
M=Image.new("RGB",(W,H),"#888"); yy=0
for r in rows:
    xx=0
    for i in r: M.paste(i,(xx,yy)); xx+=i.width+6
    yy+=max(i.height for i in r)+6
M.save(D+o)
