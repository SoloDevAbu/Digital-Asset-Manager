"""Generate isolated preview samples. Python 3, Pillow, pillow-heif, ReportLab and FFmpeg CLI for development only."""
from pathlib import Path
from PIL import Image, ImageDraw
from reportlab.pdfgen.canvas import Canvas
import subprocess, sys, math

out=Path(sys.argv[1])
out.mkdir(exist_ok=False)
large="--large" in sys.argv

def encode(source,name,options):
    subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i",source,"-threads","3",*options.split(),str(out/name)], check=True)

def art(s):
    w,h=s
    image=Image.new("RGB",s,"#23243f")
    pen=ImageDraw.Draw(image)
    for i in range(110):
        r=int(w*(.09+i*.0045))
        x=int(w*(.67-i*.002))
        y=h//2
        pen.ellipse((x-r,y-r,x+r,y+r),outline=("#ffad76" if i<45 else "#82eadd"),width=max(1,w//1400))
    return image

def book(name,n,password=None):
    c=Canvas(str(out/name),pagesize=(540,690),encrypt=password,invariant=True)
    for i in range(n):
        c.setFillColor("#1b2944")
        c.rect(0,0,540,690,fill=1,stroke=0)
        c.setFillColor("#f5ead9")
        c.setFont("Helvetica",12)
        c.drawString(36,645,"FIELD NOTES    /    STUDIO ARCHIVE")
        c.drawRightString(504,645,"%03d   /   %03d"%(i+1,n))
        c.setFont("Helvetica-Bold",46)
        c.drawString(36,546,"Motion studies")
        c.setFont("Helvetica",16)
        c.drawString(38,510,"Orbital series, edition "+str(i+1))
        for j in range(64):
            c.setStrokeColor("#fcad74" if j%3 else "#68c5d3")
            c.circle(245+70*math.sin(i+j*.07),245+j*.8,174-j*1.4)
        c.showPage()
    c.save()

if large:
    for dim in (3840,7680,16384):
        art((dim,dim*9//16)).save(out/("Study%d.jpg"%dim),quality=94)
    img=Image.new("RGBA",(8192,4096))
    pen=ImageDraw.Draw(img)
    for i in range(90):
        pen.ellipse((90*i,1000,90*i+1100,2800),outline="#f091619a",width=20)
    img.save(out/"Glass.png")
    book("Archive.pdf",520)
    encode("sine=frequency=259:sample_rate=22050:duration=3600","Hour.mp3","-b:a 32k")
    for height in (1080,2160):
        encode(f"testsrc2=size={height*16//9}x{height}:duration=14:rate=24","Cinema%d.mp4"%height,"-c:v libx264 -pix_fmt yuv420p -preset ultrafast -crf 24 -movflags faststart")
    sys.exit()

img=art((384,216))
img.save(out/"Orbit.jpg",quality=97)
# For optional platform formats generate files here, never on the release host.
from pillow_heif import register_heif_opener
register_heif_opener()
for extension in ["bmp","png","avif","heic","ico","tiff"]:
    # The ICO directory advertises 32 bpp. Its embedded PNGs need an alpha channel.
    source = img.convert("RGBA") if extension == "ico" else img
    source.save(out/("Swatch."+extension))

frames=[]
for i in range(16):
    frame=img.copy()
    pen=ImageDraw.Draw(frame)
    x=192+90*math.cos(i*math.pi/8)
    y=108+64*math.sin(i*math.pi/8)
    pen.ellipse((x-16,y-16,x+16,y+16),fill="#ff946a")
    frames.append(frame)
for ext in ("gif","webp"):
    frames[0].save(out/("Orbit."+ext),save_all=True,append_images=frames[1:],duration=90,loop=0)
(out/"Vector.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg" width="4800" height="3200" viewBox="0 0 480 320">'+''.join(f'<rect x="130" y="50" width="220" height="220" rx="35" transform="rotate({5*i} 240 160)" fill="none" stroke="#715dda" stroke-width="2"/>' for i in range(18))+'</svg>')
(out/"Study.psd").write_bytes(b"8BPS"+bytes(80))
book("Notes.pdf",6)
book("Locked.pdf",2,"sample")
for ext,codec in [("mp4","libx264 -movflags faststart"),("webm","libvpx"),("mov","libx264 -movflags faststart"),("mkv","libvpx"),("avi","mpeg4")]:
    encode("testsrc2=size=128x72:duration=3:rate=12","Loop."+ext,"-c:v "+codec)
for ext in ["wav","mp3","flac","ogg","aac","m4a"]:
    encode("aevalsrc=sin(440*2*PI*t)*(0.4+0.35*sin(t*13)):s=16000:d=3","Sound."+ext,"")
