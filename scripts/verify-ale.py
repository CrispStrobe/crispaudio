"""Synthetic ALE checks against opentimelineio 0.18.1 and otio-ale-adapter 1.1.0."""
import unittest

import opentimelineio as otio

from exchange_bridge import crisp

RT = otio.opentime.RationalTime
TR = otio.opentime.TimeRange


class AleExchange(unittest.TestCase):
    def test_crisp_to_otio(self):
        name = 'Köln 🎤 ' + 'ø' * 140 + '.wav'
        log = dict(
            heading=[['FIELD_DELIM', 'TABS'], ['FPS', '29.97'], ['VIDEO_FORMAT', '1080']],
            columns=['Name', 'Scene', 'Take', 'Tape', 'Source File', 'Start', 'End', 'Boom'],
            rows=[
                ['Tür', '004', '02', 'A001', name, '00:00:59;29', '00:01:00;02', 'José'],
                ['Hof', '004', '03', 'A001', name, '00:09:59;29', '00:10:00;01', '林'],
            ],
        )
        document, = crisp([dict(log=log)], 'Ale')
        result = otio.adapters.read_from_string(document, adapter_name='ale')
        self.assertEqual(len(result), 2)
        rate = 30000 / 1001
        for clip, row, start, frames in zip(result, log['rows'], [1799, 17981], [1, 2]):
            self.assertEqual(clip.name, row[0])
            self.assertEqual(clip.media_reference.target_url, name)
            self.assertEqual(clip.source_range, TR(RT(start, rate), RT(frames, rate)))
            self.assertEqual(dict(clip.metadata['ALE']),
                             dict(Name=row[0], Scene=row[1], Take=row[2], Tape='A001', Boom=row[7]))

    def test_otio_to_crisp(self):
        source = otio.schema.ExternalReference(target_url='外景.mxf')
        clip = otio.schema.Clip(name='Interview', media_reference=source,
                                source_range=TR(RT(90000, 25), RT(54, 25)))
        clip.metadata['ALE'] = dict(Tape='A001', Scene='007', Take='01', Unit='Kamera Süd')
        collection = otio.schema.SerializableCollection(children=[clip])
        document = otio.adapters.write_to_string(collection, adapter_name='ale', fps=25)
        log, = crisp([dict(ale=document)], 'Ale')
        self.assertEqual(dict(log['heading'])['FPS'], '25')
        row, = log['rows']
        self.assertEqual(dict(zip(log['columns'], row)), {
            'Name': 'Interview', 'Tape': 'A001', 'Scene': '007', 'Take': '01', 'Source File': '外景.mxf',
            'Start': '01:00:00:00', 'End': '01:00:02:04', 'Duration': '00:00:02:04', 'Unit': 'Kamera Süd',
        })


if __name__ == '__main__':
    unittest.main()
