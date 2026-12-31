/** The part of the builder that puts a new file in the place of the one behind a source. */
export const FILE_VERSIONS = 'file-versions';

export const fileReplacementPath = (sourceId: number | string) => `/explore?sourceId=${sourceId}#${FILE_VERSIONS}`;
