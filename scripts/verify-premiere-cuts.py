"""Compare an original Premiere object graph, hand-written FCP 7 XML and official OTIO.

This tests the readers offline. No Adobe project templates, media, editor
installation or commercial exports are needed. Run after npm ci and installing
opentimelineio==0.18.1.
"""
import unittest

import opentimelineio as otio

from exchange_bridge import crisp

RT = otio.opentime.RationalTime
TR = otio.opentime.TimeRange


def premiere(frame, slip=1, nested=False):
    """Use native ticks for two cuts of a take and its linked, slipped sound."""
    def item(n, kind, start, end, trim, delta=0):
        return f'''<{kind}ClipTrackItem ObjectID="{n}"><ClipTrackItem>
            <TrackItem><Start>{start * frame}</Start><End>{end * frame}</End></TrackItem>
            <SubClip ObjectRef="{n+10}"/></ClipTrackItem></{kind}ClipTrackItem>
          <SubClip ObjectID="{n+10}"><Clip ObjectRef="{n+20}"/><Name>Take</Name></SubClip>
          <{kind}Clip ObjectID="{n+20}"><Clip><Source ObjectRef="{kind}"/>
            <InPoint>{trim * frame + delta}</InPoint><OutPoint>{(trim + end - start) * frame + delta}</OutPoint>
          </Clip></{kind}Clip>'''

    # Give the child extra picture and sound before and after the selected
    # intervals. Its record origin differs by twenty frames from the parent.
    wrapper = ''
    if nested:
        def lane(kind, end, rate):
            return f'''<{kind}TrackGroup ObjectID="{kind}Group"><TrackGroup>
              <Tracks><Track ObjectURef="{kind}Lane"/></Tracks><FrameRate>{rate}</FrameRate></TrackGroup>
            </{kind}TrackGroup>
            <{kind}ClipTrack ObjectUID="{kind}Lane"><ClipTrack>
              <ClipItems><TrackItems><TrackItem ObjectRef="use{kind}"/></TrackItems></ClipItems>
            </ClipTrack></{kind}ClipTrack>
            <{kind}ClipTrackItem ObjectID="use{kind}"><ClipTrackItem>
              <TrackItem><Start>{10 * frame}</Start><End>{end * frame}</End></TrackItem>
              <SubClip ObjectRef="sub{kind}"/></ClipTrackItem></{kind}ClipTrackItem>
            <SubClip ObjectID="sub{kind}"><Clip ObjectRef="clip{kind}"/></SubClip>
            <{kind}Clip ObjectID="clip{kind}"><Clip><Source ObjectRef="source{kind}"/>
              <InPoint>{30 * frame}</InPoint><OutPoint>{(end + 20) * frame}</OutPoint>
            </Clip></{kind}Clip>
            <{kind}SequenceSource ObjectID="source{kind}"><SequenceSource>
              <Sequence ObjectURef="edit"/></SequenceSource></{kind}SequenceSource>'''

        wrapper = f'''<Sequence ObjectUID="outer"><Name>Review</Name>
          <Node><Properties><MZ.ZeroPoint>{1200000 * frame}</MZ.ZeroPoint></Properties></Node>
          <MarkerOwner><Markers ObjectRef="2"/></MarkerOwner>
          <PersistentGroupContainer><LinkContainer><Links><Link ObjectRef="pair"/></Links></LinkContainer></PersistentGroupContainer>
          <TrackGroups><TrackGroup><Second ObjectRef="VideoGroup"/></TrackGroup>
            <TrackGroup><Second ObjectRef="AudioGroup"/></TrackGroup></TrackGroups>
        </Sequence>
        <Link ObjectID="pair"><TrackItemGroup><TrackItems>
          <TrackItem ObjectRef="useVideo"/><TrackItem ObjectRef="useAudio"/>
        </TrackItems></TrackItemGroup></Link>
        {lane('Video', 85, frame)}
        {lane('Audio', 50, 5292000)}'''

    return f'''<PremiereData Version="3"><Project ObjectID="1"/>
      <Sequence ObjectUID="first"><Name>Review</Name></Sequence>
      <Sequence ObjectUID="edit"><Name>Review</Name>
        <Node><Properties><MZ.ZeroPoint>{1200000 * frame}</MZ.ZeroPoint></Properties></Node>
        <MarkerOwner><Markers ObjectRef="2"/></MarkerOwner>
        <PersistentGroupContainer><LinkContainer><Links><Link ObjectRef="3"/></Links></LinkContainer></PersistentGroupContainer>
        <TrackGroups><TrackGroup><Second ObjectRef="4"/></TrackGroup><TrackGroup><Second ObjectRef="5"/></TrackGroup></TrackGroups>
      </Sequence>
      <Markers ObjectID="2"><Markers><Marker><Second ObjectRef="6"/></Marker></Markers></Markers>
      <Marker ObjectID="6"><DVAMarker>{{"DVAMarker":{{"mName":"Cue","mStartTime":{{"ticks":{30 * frame}}},
        "mDuration":{{"ticks":{5 * frame}}}}}}}</DVAMarker></Marker>
      <Link ObjectID="3"><TrackItemGroup><TrackItems><TrackItem ObjectRef="10"/><TrackItem ObjectRef="12"/></TrackItems></TrackItemGroup></Link>
      <VideoTrackGroup ObjectID="4"><TrackGroup><Tracks><Track ObjectURef="v"/></Tracks><FrameRate>{frame}</FrameRate></TrackGroup></VideoTrackGroup>
      <AudioTrackGroup ObjectID="5"><TrackGroup><Tracks><Track ObjectURef="a"/></Tracks><FrameRate>5292000</FrameRate></TrackGroup></AudioTrackGroup>
      <VideoClipTrack ObjectUID="v"><ClipTrack><Track><Index>0</Index></Track>
        <ClipItems><TrackItems><TrackItem ObjectRef="10"/><TrackItem ObjectRef="11"/></TrackItems></ClipItems>
      </ClipTrack></VideoClipTrack>
      <AudioClipTrack ObjectUID="a"><ClipTrack><Track><Index>0</Index></Track>
        <ClipItems><TrackItems><TrackItem ObjectRef="12"/></TrackItems></ClipItems>
      </ClipTrack></AudioClipTrack>
      {wrapper}
      {item(10, 'Video', 20, 70, 40) if nested else item(10, 'Video', 10, 50, 50)}
      {item(11, 'Video', 85, 110, 5) if nested else item(11, 'Video', 65, 85, 5)}
      {item(12, 'Audio', 20, 78, 40, slip * 5292000) if nested else item(12, 'Audio', 10, 50, 50, slip * 5292000)}
      <VideoMediaSource ObjectID="Video"><MediaSource><Media ObjectURef="file"/></MediaSource></VideoMediaSource>
      <AudioMediaSource ObjectID="Audio"><MediaSource><Media ObjectURef="file"/></MediaSource></AudioMediaSource>
      <Media ObjectUID="file"><FilePath>/example/take.mov</FilePath><Title>take.mov</Title>
        <VideoStream ObjectRef="7"/><AudioStream ObjectRef="8"/></Media>
      <VideoStream ObjectID="7"><FrameRate>{frame}</FrameRate><Duration>2540160000000</Duration></VideoStream>
      <AudioStream ObjectID="8"><FrameRate>5292000</FrameRate><Duration>2540160000000</Duration></AudioStream>
    </PremiereData>'''


def reference_xml(ntsc):
    # Audio trim in the XML is the nominal frame interval plus a one-sample slip.
    head, tail = (423788652000, 762815340000) if ntsc else (508037292000, 914462892000)
    return f'''<xmeml version="5"><sequence><name>Review</name>
      <rate><timebase>{30 if ntsc else 25}</timebase><ntsc>{str(ntsc).upper()}</ntsc></rate>
      <timecode><frame>1200000</frame><displayformat>NDF</displayformat></timecode>
      <marker><name>Cue</name><in>30</in><out>35</out></marker><media>
        <video><track><clipitem id="v"><name>Take</name><start>10</start><end>50</end><in>50</in><out>90</out>
          <file id="f"><name>take.mov</name><pathurl>file:///example/take.mov</pathurl></file>
          <link><linkclipref>a</linkclipref></link></clipitem>
          <clipitem><name>Take</name><start>65</start><end>85</end><in>5</in><out>25</out><file id="f"/></clipitem>
        </track></video>
        <audio><track><clipitem id="a"><name>Take</name><start>10</start><end>50</end><in>50</in><out>90</out>
          <pproTicksIn>{head}</pproTicksIn><pproTicksOut>{tail}</pproTicksOut>
          <file id="f"/><link><linkclipref>v</linkclipref></link></clipitem>
        </track></audio>
      </media></sequence></xmeml>'''


def reference_otio(ntsc):
    fps = 30000 / 1001 if ntsc else 25
    edit = otio.schema.Timeline(name='Review', global_start_time=RT(1200000, fps))
    edit.tracks.markers.append(otio.schema.Marker(name='Cue', marked_range=TR(RT(30, fps), RT(5, fps))))
    for kind in ('Video', 'Audio'):
        track = otio.schema.Track(kind=kind)
        track.append(otio.schema.Gap(duration=RT(10, fps)))
        source = TR(RT(50, fps), RT(40, fps)) if kind == 'Video' else TR(
            RT(80081 if ntsc else 96001, 48000), RT(64064 if ntsc else 76800, 48000))
        ref = otio.schema.ExternalReference(target_url='file:///example/take.mov')
        track.append(otio.schema.Clip(name='Take', media_reference=ref, source_range=source,
                                      metadata={'crispaudio': {'link_group': 'pair'}}))
        if kind == 'Video':
            track.append(otio.schema.Gap(duration=RT(15, fps)))
            track.append(otio.schema.Clip(name='Take', media_reference=ref, source_range=TR(RT(5, fps), RT(20, fps))))
        edit.tracks.append(track)
    return otio.adapters.write_to_string(edit, adapter_name='otio_json')


class PremiereCuts(unittest.TestCase):
    def compare(self, native, reference):
        for field in ('duration', 'frameRate', 'globalStart'):
            self.assertAlmostEqual(native[field], reference[field], delta=1e-9, msg=field)
        for edit in native, reference:
            self.assertEqual(edit['name'], 'Review')
            picture, sound = edit['tracks']
            self.assertEqual([picture['kind'], sound['kind']], ['Video', 'Audio'])
            first, second = picture['clips']
            audio, = sound['clips']
            self.assertTrue(first.get('linkGroup'))
            self.assertEqual(first['linkGroup'], audio.get('linkGroup'))
            self.assertNotIn('linkGroup', second)
            self.assertEqual(first['mediaKey'], second['mediaKey'])
            self.assertEqual(len(edit['media']), 2)
            for track in edit['tracks']:
                for clip in track['clips']:
                    media, = [m for m in edit['media'] if m['key'] == clip['mediaKey']]
                    self.assertEqual(media['kind'], track['kind'])
                    self.assertTrue(media['url'].endswith('/example/take.mov'))
            marker, = edit['markers']
            self.assertEqual(marker['name'], 'Cue')
        for field in ('start', 'duration'):
            self.assertAlmostEqual(native['markers'][0][field], reference['markers'][0][field], delta=1e-9)
        for left, right in zip(native['tracks'], reference['tracks'], strict=True):
            for a, b in zip(left['clips'], right['clips'], strict=True):
                for field in ('startTime', 'duration', 'sourceOffset'):
                    self.assertAlmostEqual(a[field], b[field], delta=1e-9, msg=field)

    def test_two_rates_and_shifted_source(self):
        native = crisp([dict(xml=premiere(frame, slip), key='uid:edit')
                        for frame in (10160640000, 8475667200) for slip in (1, 2)], 'Premiere')
        expanded = crisp([dict(xml=premiere(frame, slip, nested=True), key='uid:outer', nests='expand')
                          for frame in (10160640000, 8475667200) for slip in (1, 2)], 'Premiere')
        xml = crisp([dict(xml=reference_xml(ntsc), index=0) for ntsc in (False, True)])
        official = crisp([dict(otio=reference_otio(ntsc)) for ntsc in (False, True)], 'Otio')
        for i in range(2):
            for reference in (xml[i]['cuts'], official[i]):
                for cases in native, expanded:
                    self.compare(cases[2*i], reference)
                    # An extra sample changes both source endpoints, never the edit length.
                    with self.assertRaisesRegex(AssertionError, 'sourceOffset'):
                        self.compare(cases[2*i+1], reference)


if __name__ == '__main__':
    unittest.main(verbosity=2)
