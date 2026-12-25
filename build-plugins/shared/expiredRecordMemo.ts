/**
 * What the archived pages of one posting have in common.
 *
 * A posting is published under every address it ever had: the expired sweep of
 * run 51779397308 read about 124,000 records for 1,089,846 addresses, and wrote
 * title, description and salary again for each of them. The sweep order decides
 * which page owns an address, so the addresses of a posting cannot be put next
 * to each other; the texts can be kept until the next one asks for them.
 *
 * Values must depend on the record and on nothing else that changes in the
 * sweep, and readers must not change them. Without a `record` nothing is kept:
 * that is for pages which also read other sources. The least recently used
 * records leave first.
 */
export class ExpiredRecordMemo {
  private readonly records = new Map<object, Map<string, unknown>>();

  constructor(private readonly maxRecords = 1024) {}

  get size(): number { return this.records.size; }

  clear(): void { this.records.clear(); }

  get<T>(record: object | undefined, key: string, compute: () => T): T {
    if (!record) return compute();
    let values = this.records.get(record);
    if (values) {
      this.records.delete(record);
    } else {
      values = new Map();
      if (this.records.size >= this.maxRecords) this.records.delete(this.records.keys().next().value!);
    }
    this.records.set(record, values);
    if (values.has(key)) return values.get(key) as T;
    const value = compute();
    values.set(key, value);
    return value;
  }
}
