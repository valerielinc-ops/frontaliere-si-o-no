/** `query.select(...fields)` di Firestore su uno snapshot finto: stesso documento, solo quei campi. */
export function projectSnapshot<T extends { data: () => any }>(snapshot: T, fields: string[]): T {
  const projected = () => {
    const data = snapshot.data();
    return data && Object.fromEntries(Object.entries(data).filter(([key]) => fields.includes(key)));
  };
  return new Proxy(snapshot, { get: (target, key) => (key === 'data' ? projected : Reflect.get(target, key)) });
}
