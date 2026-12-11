import type {AudioSource, TimelineProject} from '../../types/audio';
import {writeOtio} from '../cutInterchange';
import {aafWarnings, toAaf, type AafEdit, type AafLevels} from './aaf';
import {projectCuts} from './projectCuts';
import {OTIO_MAX_BYTES} from './readOtio';
import {writeFcpxml} from './writeFcpxml';

export interface Snapshot {
  project: TimelineProject;
  sources: Map<string, AudioSource>;
}
export interface PortableFormats {
  otio: boolean;
  schema: 'Clip.1' | 'Clip.2';
  fcpxml: boolean;
  aaf: boolean;
  aafLevels?: AafLevels;
}

interface Documents {
  otio?: string;
  fcpxml?: string;
  aaf?: AafEdit;
}

// Resolve a single cut list. Only request files referenced by at least one
// chosen export. AAF alone omits pictures and muted audio.
export function portableDocuments({project, sources}: Snapshot, formats: PortableFormats, language: 'en' | 'de') {
  if (!formats.otio && !formats.fcpxml && !formats.aaf) throw new Error('otio.portableChoose');
  const cuts = projectCuts(project, sources, language);
  const documents: Documents = {};
  const warnings = new Set(cuts.warnings);
  function addWarnings(format: string, values: string[]) {
    for (const value of values) if (!warnings.has(value)) {
      warnings.add(value.startsWith(format) ? value : format + ' · ' + value);
    }
  }
  if (formats.aaf) {
    documents.aaf = toAaf(cuts, formats.aafLevels);
    addWarnings('AAF', aafWarnings(cuts, language, formats.aafLevels));
  }
  const media = formats.otio || formats.fcpxml ? cuts.media : documents.aaf!.sources;
  if (!media.length) throw new Error('otio.portableEmpty');
  const links = new Set<string>();
  for (const {url, name} of media) {
    if (!url || !/^file:\/\/\/[^/]/.test(url)) {
      throw new Error(name + ' · ' + (language === 'de'
        ? 'Verknüpfe die Originaldatei über einen absoluten lokalen Pfad.'
        : 'Link the original file using an absolute local path.'));
    }
    links.add(url);
  }
  if (links.size > 512) throw new Error('otio.portableLimit');
  if (formats.otio) {
    const otio = writeOtio(cuts, formats.schema, language);
    documents.otio = JSON.stringify(otio.document);
    addWarnings('OTIO', otio.warnings);
    if (new TextEncoder().encode(documents.otio).length > OTIO_MAX_BYTES) throw new Error('otio.portableLimit');
  }
  if (formats.fcpxml) {
    const xml = writeFcpxml(cuts, language);
    documents.fcpxml = xml.text;
    addWarnings('FCPXML', xml.warnings);
  }
  return {documents, links: [...links], warnings: [...warnings]};
}
