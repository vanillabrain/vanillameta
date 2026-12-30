import express = require('express');

/** This route takes a file and reads it itself, whatever type the sender gives the file. */
const FILE_UPLOAD = '/v1/mcp/artifact-images';

/** Each family of routes takes only as much as it needs. The first parser that matches reads the body. */
export function useBodyParsers(app: express.Express): void {
  const use = (path: string, parser: express.RequestHandler) =>
    app.use(path, (req, res, next) =>
      req.originalUrl.split('?')[0] === FILE_UPLOAD ? next() : parser(req, res, next),
    );
  // Private reports can contain encoded image blocks.
  use('/v1/reports', express.json({ limit: '3mb' }));
  // An HTML or document artifact holds up to 200,000 characters, about 600 KB of Korean text.
  use('/v1/mcp', express.json({ limit: '1mb' }));
  // Up to 5 MB of images, a third larger as text, beside the text.
  use('/v1/ai-artifacts', express.json({ limit: '8mb' }));
  use('/', express.json({ limit: '100kb' }));
  use('/', express.urlencoded({ limit: '100kb', extended: true }));
}
