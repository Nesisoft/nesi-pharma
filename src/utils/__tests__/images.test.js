import { describe, it, expect, afterEach } from 'vitest';
import { fitWithin, turnRight, imageFileProblem, cameraProblem, blobToBase64, IMAGE_SIZES } from '../images';

describe('pictures before they are saved', () => {
  afterEach(() => {
    delete navigator.mediaDevices;
  });

  it('shrinks to the longest side, never enlarges, keeps the shape', () => {
    expect(fitWithin(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(3000, 4000, 1600)).toEqual({ width: 1200, height: 1600 });
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(5000, 10, 240)).toEqual({ width: 240, height: 1 });
    expect(IMAGE_SIZES.scan.maxSide).toBe(1600);
    expect(IMAGE_SIZES.thumbnail.maxSide).toBe(240);
  });

  it('turns a quarter at a time', () => {
    expect([0, 90, 180, 270].map(turnRight)).toEqual([90, 180, 270, 0]);
    expect(turnRight(undefined)).toBe(90);
  });

  it('takes pictures only, of a size a PC can open', () => {
    expect(imageFileProblem(null)).toMatch(/Choose a photo/);
    expect(imageFileProblem({ type: 'application/pdf', size: 10 })).toMatch(/JPEG, PNG or WebP/);
    expect(imageFileProblem({ type: 'image/jpeg', size: 50 * 1024 * 1024 })).toMatch(/too large/);
    expect(imageFileProblem({ type: 'image/png', size: 2_000_000 })).toBeNull();
  });

  it('says why the camera can\'t be used', () => {
    expect(cameraProblem(new Error('x'))).toMatch(/no camera access/);
    navigator.mediaDevices = { getUserMedia: () => {} };
    expect(cameraProblem({ name: 'NotAllowedError' })).toMatch(/Privacy & security > Camera/);
    expect(cameraProblem({ name: 'NotFoundError' })).toMatch(/No camera was found/);
    expect(cameraProblem({ name: 'NotReadableError' })).toMatch(/in use by another program/);
    // A virtual camera with no picture ("Timeout starting video source")
    expect(cameraProblem({ name: 'AbortError' })).toMatch(/sent no picture/);
    expect(cameraProblem({ name: 'SomethingElse' })).toMatch(/could not be started/);
  });

  it('turns a picture into base64 for the server', async () => {
    const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: 'image/jpeg' });
    expect(await blobToBase64(blob)).toBe('/9j/4A==');
  });
});
