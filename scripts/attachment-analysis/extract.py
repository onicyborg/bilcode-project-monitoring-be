"""Extract bounded DOCX text without executing embedded content."""
import json
import sys
import zipfile
import xml.etree.ElementTree as ET

LIMIT = 20 * 1024 * 1024
try:
    with zipfile.ZipFile(sys.argv[1]) as archive:
        entries = archive.infolist()
        if len(entries) > 2000 or sum(e.file_size for e in entries) > LIMIT:
            raise ValueError('DOCX decompressed content exceeds limit')
        entry = archive.getinfo('word/document.xml')
        if entry.file_size > 4 * 1024 * 1024:
            raise ValueError('DOCX main XML exceeds limit')
        xml = archive.read(entry)
        if b'<!DOCTYPE' in xml or b'<!ENTITY' in xml:
            raise ValueError('XML declarations are not supported')
        root = ET.fromstring(xml)
        ns = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
        paragraphs = [
            ''.join(t.text or '' for t in p.findall('.//w:t', ns))
            for p in root.findall('.//w:p', ns)
        ]
        print(json.dumps({'text': '\n'.join(paragraphs),
                          'embeddedImages': sum(e.filename.startswith('word/media/') for e in entries)}))
except Exception:
    print('DOCX extraction failed or resource limit exceeded', file=sys.stderr)
    sys.exit(1)
