import { createContext } from 'react';

/** The pictures of an artifact by id, as data: addresses. Its content names them as `vm-image:<id>`. */
export type ShownImages = Record<string, string>;

const REFERENCE = /vm-image:([0-9a-f]{16})(?![0-9a-f])/g;

/** Puts the pictures into a page. Its frame loads nothing from outside, and a data: address is no request. */
export const withImages = (html: string, images: ShownImages = {}) =>
  html.replace(REFERENCE, (address, id) => images[id] ?? address);

/** The picture behind an address, or nothing for any other address. */
export const imageAt = (address: string | undefined, images: ShownImages) => {
  const [, id] = /^vm-image:([0-9a-f]{16})$/.exec(address ?? '') ?? [];
  return id && images[id];
};

export const ImagesContext = createContext<ShownImages>({});
