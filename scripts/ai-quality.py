"""Offline CPU diagnostic, not a general-purpose relevance score. Requires Pillow.
Use DAM_AI_FIXTURE for the fixture photos and pass each pinned model root after the binary.
All drawn scenes below are original test fixtures. No model downloads or user assets.
"""
import json
import math
import os
from pathlib import Path
import struct
import subprocess
import sys
import time

from PIL import Image, ImageDraw, ImageFont, ImageOps

photos = Path(os.environ["DAM_AI_FIXTURE"]) / "fixtures"
cases = []


def add(image, prompt, label):
    data = ImageOps.fit(image.convert("RGB"), (224, 224)).tobytes()
    cases.append((data, prompt, label))


for name, prompt in [
    ("astronaut.png", "an astronaut in a spacesuit"),
    ("coffee.png", "a photograph of a cup of coffee"),
    ("chelsea.png", "a photograph of a cat"),
    ("horse.png", "a silhouette of a horse"),
    ("camera.png", "a black and white photograph of a cameraman"),
    ("rocket.jpg", "a rocket on a launch pad"),
]:
    with Image.open(photos / name) as picture:
        add(picture, prompt, "photography")


def scene(bg):
    global image, draw
    image = Image.new("RGB", (480, 480), bg)
    draw = ImageDraw.Draw(image)


def text(x, y, value, size, color, face="Sans-Bold"):
    font = ImageFont.truetype("DejaVu" + face + ".ttf", size)
    draw.text((x, y), value, font=font, fill=color, anchor="mm")


for dark in (False, True):
    bg, card, fg, accent = (("#151425", "#26253d", "white", "#a281ff") if dark
                            else ("#ebf1f5", "white", "#16304b", "#1982e3"))
    scene(bg)
    draw.rectangle((0, 0, 85, 480), card)
    for y in range(65, 320, 45):
        draw.rounded_rectangle((12, y, 73, y+10), 5, accent if y==65 else bg)
    text(209, 40, "Analytics", 30, fg)
    for i in range(3):
        x = 103+123*i
        draw.rounded_rectangle((x, 84, x+110, 161), 11, card)
        text(x+55, 123, ["$450", "12K", "68%"][i], 24, fg)
    draw.rounded_rectangle((103, 180, 461, 445), 12, card)
    for i, h in enumerate([80, 60, 84, 105, 64, 132, 152, 105, 127, 168, 190]):
        x = 125+i*29
        draw.rectangle((x, 415-h, x+16, 415), accent)
    add(image, ("dark dashboard with purple bar charts" if dark else
                "white dashboard with blue bar charts"), "user interface design")

for sunset in (False, True):
    scene("#f38762" if sunset else "#87cef1")
    draw.ellipse((240, 60, 385, 205), "#ffdf93" if sunset else "white")
    for i, shade in enumerate(["#65597b", "#353651", "#1c2945"]):
        y = 80*i
        draw.polygon([(0,210+y),(110,96+y),(246,265+y),(395,144+y),(480,215+y),
                      (480,480),(0,480)], shade)
    add(image, ("mountains at orange sunset" if sunset else "mountains under a blue sky"),
        "landscape illustration")

for color in ["red", "blue"]:
    scene("#faf6ee")
    draw.arc((254, 131, 413, 310), 255, 98, fill=color, width=26)
    draw.rounded_rectangle((76, 125, 322, 365), 46, color)
    draw.ellipse((77, 95, 321, 166), "#333133", color, width=14)
    add(image, f"a {color} coffee mug on white", "product illustration of a mug")

for castle in (True, False):
    scene("#dfe9f5")
    draw.rectangle((0, 405, 480, 480), "#709663")
    draw.rectangle((70, 198 if castle else 68, 405, 406), "#b29a89" if castle else "#eff4ff")
    if castle:
        for x in (55, 315):
            draw.rectangle((x, 115, x+105, 405), "#9e8975")
            draw.polygon([(x-14,116),(x+51,25),(x+120,116)], "#742233")
        draw.rounded_rectangle((199, 290, 276, 425), 35, "#503e36")
    else:
        for y in range(88, 380, 45):
            for x in range(90, 370, 51):
                draw.rectangle((x,y,x+35,y+27), "#2b5679")
    add(image, "a castle with two towers" if castle else "a modern office building with glass windows",
        "building architecture")

for glyph, symbol in [("heart",0),("star",1),("mail",2),("search",3)]:
    scene("#2163c7")
    if symbol == 0:
        draw.ellipse((75,100,254,278), "white")
        draw.ellipse((226,100,405,278), "white")
        draw.polygon([(91,240),(388,240),(240,399)], "white")
    elif symbol == 1:
        draw.polygon([(240,49),(295,178),(435,178),(321,263),(371,410),(240,321),
                      (109,410),(157,263),(45,178),(184,178)], "white")
    elif symbol == 2:
        draw.rounded_rectangle((55,118,425,362), 18, outline="white", width=24)
        draw.line([(61,136),(240,271),(419,136)],"white",24)
    else:
        draw.ellipse((83,74,315,306),outline="white",width=34)
        draw.line((270,266,405,401),"white",38)
    add(image, f"white {glyph} icon on a blue background", "mobile app icon")

for face in ["Serif","Sans-Bold"]:
    scene("#ffdb67" if face=="Serif" else "#161617")
    tint = "black" if face=="Serif" else "white"
    text(240,180,"Aa",193,tint,face)
    text(240,335,"TYPE  0123",54,tint,face)
    add(image, ("black serif typography on yellow" if face=="Serif" else
                "bold white typography on black"), "typography specimen")

for name, color in [("SUMMIT", "#154738"), ("SOLAR", "#c37a26")]:
    scene("white")
    if name == "SUMMIT":
        draw.polygon([(121,239),(240,71),(359,239),(300,239),(240,160),(178,239)],color)
    else:
        draw.ellipse((155,70,325,240),color)
    text(240,306,name,62,color)
    add(image, ("green mountain logo" if name=="SUMMIT" else "orange circle logo"),
        "brand logo design")


def unit(v):
    norm = math.sqrt(sum(x*x for x in v))
    return [x/norm for x in v]


def quant(v):
    scale = 127/max(map(abs,v))
    return unit([math.copysign(int(abs(x)*scale+0.5), x) for x in v])


def rank(v, refs):
    return sorted(((sum(a*b for a,b in zip(v,r)), i) for i,r in enumerate(refs)), reverse=True)


def run(root):
    labels = list(dict.fromkeys(label for _,_,label in cases))
    env = dict(os.environ, DAM_ENCODER_ROOT=str(root), RAYON_NUM_THREADS="1", CANDLE_NUM_THREADS="1")
    start = time.monotonic()
    with subprocess.Popen([sys.argv[1], "--dam-encoder"], env=env,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
        def encode(data):
            if isinstance(data,str):
                data = data.encode()
            child.stdin.write(struct.pack("<I",len(data))+data)
            child.stdin.flush()
            return struct.unpack("<512f",child.stdout.read(2048))
        images = [encode(pixels) for pixels,_,_ in cases]
        descriptions = [quant(encode(prompt)) for _,prompt,_ in cases]
        categories = [encode("a picture of "+label) for label in labels]
        child.stdin.close()
        assert child.wait(timeout=10)==0

    vectors = [quant(img) for img in images]
    retrieval = [rank(q,vectors) for q in descriptions]
    positions = [[j for _,j in matches].index(i)+1 for i,matches in enumerate(retrieval)]
    tag = [[labels[k] for _,k in rank(v,categories)] for v in images]
    print(json.dumps(dict(
        weights="INT8" if (Path(root)/"model.int8").exists() else "FP32", n=len(cases),
        seconds=round(time.monotonic()-start,2),
        recall1=positions.count(1), recall5=sum(x<=5 for x in positions),
        tag1=sum(row[0]==c[2] for row,c in zip(tag,cases)),
        tag3=sum(c[2] in row[:3] for row,c in zip(tag,cases)),
        top1_errors=[(i,row[0][1]) for i,row in enumerate(retrieval) if row[0][1]!=i],
        threshold_030_wrong_pairs=sum(score>=0.30 and i!=j for i,row in enumerate(retrieval) for score,j in row),
        threshold_030_correct=sum(score>=0.30 and i==j for i,row in enumerate(retrieval) for score,j in row),
        negative_pairs=len(cases)*(len(cases)-1),
    )),flush=True)
    return vectors


if __name__=="__main__":
    if len(sys.argv)<3:
        raise SystemExit("Pass the release application binary and one or more verified model directories")
    reference = run(sys.argv[2])
    for model in sys.argv[3:]:
        candidate = run(model)
        similarity = [sum(x*y for x,y in zip(a,b)) for a,b in zip(reference,candidate)]
        print("Paired stored image cosine, mean and minimum",sum(similarity)/len(cases),min(similarity))
