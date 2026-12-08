# Document editing and AI

The desktop design demonstrates a document body, a separate AI request and a proposed edit.

## Sub-features

- DOC-01: Open the editor from the artifact list.
- DOC-02: View an example AI proposal and apply its simulated change.

## How to get to it (user POV)

From `아티팩트`, choose `문서 만들기`.

## Driving it with ego-browser

Preconditions: Present has opened the list frame. Capture the list, click `문서 만들기`, inspect the editor and capture it. Click `요청 보내기`; verify the three-item AI proposal. Click `제안을 본문에 적용`; verify the example next-quarter tasks appear in the body. Capture both states.

## Gotchas

The request and edit controls illustrate a design: typed input and actual model invocation are not supported by this prototype. The saved screen is a separate static frame, not evidence that AI text persisted.
