import { describe, expect, it } from 'vitest';
import { isWeakPin } from '@/lib/pinPolicy';

describe('isWeakPin', () => {
  it.each(['0000', '9999', '1234', '4321', '6789', '1212', '123456', '123123'])('refuse %s', pin => {
    expect(isWeakPin(pin)).toBe(true);
  });
  it.each(['2580', '4826', '1357', '1990', '1123', '7701'])('accepte %s', pin => {
    expect(isWeakPin(pin)).toBe(false);
  });
});
