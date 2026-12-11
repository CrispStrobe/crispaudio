"""Rebuild the empty AAF dictionary. Only needed by maintainers (pyaaf2==1.7.1)."""
import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID
import aaf2

with TemporaryDirectory() as temp:
    path = Path(temp) / 'dictionary.aaf'
    with aaf2.open(str(path), 'w', extensions=False) as f:
        # DataDefinition and ContainerFormat weak references use entries 2 and 3.
        assert f.weakref_index([2, 0x3b04, 0x2608]) == 3
        ident = f.header['IdentificationList'][0]
        ident['ProductName'].value = 'CrispAudio'
        ident['CompanyName'].value = 'CrispStrobe'
        ident['ProductVersionString'].value = 'Linked PCM 1'
        ident['ProductID'].value = UUID('f2f04e83-a4ec-44c5-8713-587b32cf1cce')
        ident['Platform'].value = 'Rust'
        ident['GenerationAUID'].value = UUID(int=0)
        ident['Date'].value = f.header['LastModified'].value = datetime.datetime(2000, 1, 1)
    with aaf2.open(str(path), 'r') as f:
        assert not list(f.content.mobs) and not list(f.content.essencedata)
        assert f.weakref_table[2:] == [[2, 0x3b04, 0x2605], [2, 0x3b04, 0x2608]]
    (Path(__file__).resolve().parents[1] / 'aaf' / 'dictionary.aaf').write_bytes(path.read_bytes())
