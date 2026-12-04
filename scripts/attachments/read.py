import base64, io, json, os, resource, subprocess, sys, tempfile, zipfile
import xml.etree.ElementTree as ET
resource.setrlimit(resource.RLIMIT_AS, (768*1024*1024,768*1024*1024))
resource.setrlimit(resource.RLIMIT_CPU, (35,35))
resource.setrlimit(resource.RLIMIT_FSIZE, (12*1024*1024,12*1024*1024))
os.environ["OMP_THREAD_LIMIT"]="1"
path, kind = sys.argv[1:3]
images=[]; notes=[]; text=''
def run(args):
    return subprocess.run(args, check=True, capture_output=True, timeout=12).stdout

def image(data):
    from PIL import Image
    im=Image.open(io.BytesIO(data)); im.thumbnail((1500,1500))
    out=io.BytesIO(); im.convert('RGB').save(out,format='JPEG',quality=80)
    if len(out.getvalue())>500000:raise ValueError('image size')
    return base64.b64encode(out.getvalue()).decode()

with tempfile.TemporaryDirectory() as work:
    if kind=='.docx':
        with zipfile.ZipFile(path) as z:
            if len(z.infolist())>2000 or sum(e.file_size for e in z.infolist())>20*1024*1024:raise ValueError('zip budget')
            if z.getinfo('word/document.xml').file_size>4*1024*1024:raise ValueError('xml budget')
            data=z.read('word/document.xml')
            if b'<!DOCTYPE' in data or b'<!ENTITY' in data:raise ValueError('xml entities')
            ns={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
            root=ET.fromstring(data)
            text='\n'.join(''.join(t.text or '' for t in p.findall('.//w:t',ns)) for p in root.findall('.//w:p',ns))
            media=[e for e in z.infolist() if e.filename.startswith('word/media/')]
            for e in media[:6]:
                try:images.append(image(z.read(e)))
                except Exception:notes.append('Gambar tertanam tidak dapat dibaca.')
            if len(media)>6:notes.append('Jumlah gambar dokumen melebihi batas enam; perlu review visual.')
            if b'<m:oMath' in data:notes.append('Dokumen mengandung rumus Office; verifikasi rumus asli diperlukan.')
    elif kind=='.pdf':
        info=run(['pdfinfo',path]).decode(errors='replace')
        pages=int(next(l.split(':')[1] for l in info.splitlines() if l.startswith('Pages:')))
        if pages>40:raise ValueError('page budget')
        text=run(['pdftotext','-layout','-enc','UTF-8',path,'-']).decode(errors='replace')
        chunks=text.split('\f')
        for number in range(1,min(pages,6)+1):
            target=os.path.join(work,str(number))
            run(['pdftoppm','-f',str(number),'-l',str(number),'-singlefile','-scale-to','1500','-jpeg',path,target])
            data=open(target+'.jpg','rb').read();images.append(image(data))
            if len(chunks[number-1].strip())<80:
                try:text+='\n[OCR halaman '+str(number)+']\n'+run(['tesseract',target+'.jpg','stdout','-l','eng','--psm','3']).decode(errors='replace')
                except Exception:notes.append('OCR gagal; perlu review halaman scan.')
        if pages>6:notes.append('Teks seluruh halaman diambil; visual halaman setelah halaman 6 belum diperiksa.')
    elif kind in ('.html', '.txt'):
        data=open(path,'rb').read().decode('utf-8', errors='replace')
        if kind=='.html':
            from html.parser import HTMLParser
            class VisibleText(HTMLParser):
                def __init__(self):
                    super().__init__(); self.hidden=0; self.parts=[]
                def handle_starttag(self,tag,attrs):
                    if tag in ('script','style','template','noscript'): self.hidden+=1
                def handle_endtag(self,tag):
                    if tag in ('script','style','template','noscript'): self.hidden=max(0,self.hidden-1)
                def handle_data(self,data):
                    if not self.hidden and data.strip(): self.parts.append(data.strip())
            parser=VisibleText(); parser.feed(data); text='\n'.join(parser.parts)
            if len(text.strip())<80: notes.append('Halaman publik menyediakan sedikit teks; isi dinamis mungkin belum terbaca.')
        else: text=data
    else:
        data=open(path,'rb').read();images.append(image(data))
        try:text=run(['tesseract',path,'stdout','-l','eng','--psm','3']).decode(errors='replace')
        except Exception:notes.append('OCR gambar tidak tersedia; gunakan hasil vision.')
if len(text)>100000: text=text[:100000];notes.append('Teks terpotong oleh batas ukuran; perlu review dokumen asli.')
if not text.strip() and not images:raise ValueError('unreadable')
print(json.dumps({'text':text,'images':images,'notes':notes}))
