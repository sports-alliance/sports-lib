export class CapacityFingerprint {
  private first = 0x811c9dc5;
  private second = 0x9e3779b9;

  add(label: string, value: string | number | undefined): void {
    const encodedValue =
      Number.isFinite(value)
        ? `n:${value};`
        : `s:${String(value).length}:${String(value)};`;

    this.update(`${label.length}:${label}${encodedValue}`);
  }

  digest(prefix = 'three-dimensional-capacity'): string {
    return `${prefix}:${toHex(this.first)}${toHex(this.second)}`;
  }

  private update(value: string): void {
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      this.first = Math.imul(this.first ^ code, 0x01000193);
      this.second = Math.imul(this.second ^ code, 0x85ebca6b);
      this.second ^= this.second >>> 13;
    }
  }
}

function toHex(value: number): string {
  return (value >>> 0).toString(16).padStart(8, '0');
}
