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
        # Reserve the indices used by the native writer before registering
        # parameters, whose weak references can extend the table too.
        assert f.weakref_index([2, 0x3b04, 0x2603]) == 4
        assert f.weakref_index([2, 0x3b04, 0x2609]) == 5
        # AMWA AS-01 §12.17 defines the mono operation. Stereo uses the
        # separate SDK definition for one interleaved two-channel signal.
        amplitude = f.create.ParameterDef('e4962321-2267-11d3-8a4c-0050040ef7d2',
                                          'Amplitude multiplier', 'Amplitude multiplier', 'Rational')
        f.dictionary.register_def(amplitude)
        for uid, name in [('9d2ea894-0968-11d3-8a38-0050040ef7d2', 'Mono Audio Gain'),
                          ('9d2ea895-0968-11d3-8a38-0050040ef7d2', 'Stereo Audio Gain')]:
            operation = f.create.OperationDef(uid, name, name)
            operation.media_kind = 'sound'
            operation.number_inputs = 1
            operation['Bypass'].value = 1
            operation['IsTimeWarp'].value = False
            operation.parameters.append(amplitude)
            f.dictionary.register_def(operation)
        f.dictionary.register_def(f.create.InterpolationDef(
            '5b6c85a4-0ede-11d3-80a9-006008143e6f', 'Linear', 'Linear interpolation'))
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
        assert f.weakref_table[2:] == [[2, 0x3b04, pid]
                                       for pid in (0x2605, 0x2608, 0x2603, 0x2609, 0x2604)]
        for name in ('Mono Audio Gain', 'Stereo Audio Gain'):
            parameter, = f.dictionary.lookup_operationdef(name).parameters
            assert parameter.typedef == f.dictionary.lookup_typedef('Rational')
    (Path(__file__).resolve().parents[1] / 'aaf' / 'dictionary.aaf').write_bytes(path.read_bytes())
