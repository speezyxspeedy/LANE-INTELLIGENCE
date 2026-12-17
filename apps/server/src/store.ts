import type { Firestore, Transaction } from 'firebase-admin/firestore';

export type RecordData = Record<string, unknown>;
export type Entity = { id: string };
export interface Reader {
  get<T extends Entity>(collection: string, id: string): Promise<T | undefined>;
  list<T extends Entity>(collection: string, filter?: readonly [string, unknown]): Promise<T[]>;
  activeReservations<T extends Entity>(zoneId?: string, userId?: string): Promise<T[]>;
  reservationHistory<T extends Entity>(userId: string | undefined, limit: number, before?: number): Promise<T[]>;
}
export interface Writer extends Reader {
  put<T extends Entity>(collection: string, record: T): void;
}
export interface Store extends Reader {
  atomic<T>(callback: (writer: Writer) => Promise<T>): Promise<T>;
}

export class MemoryStore implements Store {
  private records = new Map<string, Map<string, Entity>>();
  private tail = Promise.resolve();
  async get<T extends Entity>(collection: string, id: string) {
    const value = this.records.get(collection)?.get(id);
    return value ? structuredClone(value as T) : undefined;
  }
  async list<T extends Entity>(collection: string, filter?: readonly [string, unknown]) {
    const values = [...(this.records.get(collection)?.values() ?? [])];
    return structuredClone(values.filter(record => !filter || (record as RecordData)[filter[0]] === filter[1])) as T[];
  }
  async activeReservations<T extends Entity>(zoneId?: string, userId?: string) {
    const rows = await this.list<Entity & { open: boolean; zoneId: string; userId: string }>('parkingReservations', ['open', true]);
    return rows.filter(row => (!zoneId || row.zoneId === zoneId) && (!userId || row.userId === userId)) as unknown as T[];
  }
  async reservationHistory<T extends Entity>(userId: string | undefined, limit: number, before?: number) {
    const rows = await this.list<Entity & { createdAt: number }>('parkingReservations', userId ? ['userId', userId] : undefined);
    return rows.filter(row => before === undefined || row.createdAt < before)
      .sort((a, b) => b.createdAt - a.createdAt).slice(0, limit) as unknown as T[];
  }
  atomic<T>(callback: (writer: Writer) => Promise<T>) {
    const operation = this.tail.then(async () => {
      const pending: [string, Entity][] = [];
      const result = await callback({ get: this.get.bind(this), list: this.list.bind(this),
        activeReservations: this.activeReservations.bind(this), reservationHistory: this.reservationHistory.bind(this),
        put: (col, record) => pending.push([col, structuredClone(record)]) });
      for (const [collection, record] of pending) {
        const records = this.records.get(collection) ?? new Map();
        records.set(record.id, record);
        this.records.set(collection, records);
      }
      return result;
    });
    this.tail = operation.then(() => undefined, () => undefined);
    return operation;
  }
}

export class FirestoreStore implements Store {
  constructor(private db: Firestore, private sandbox: boolean) {}
  private collection(name: string) {
    return this.sandbox ? this.db.collection('environments').doc('sandbox').collection(name) : this.db.collection(name);
  }
  private reader(transaction?: Transaction): Reader {
    return {
      get: async <T extends Entity>(name: string, id: string) => {
        const ref = this.collection(name).doc(id);
        const doc = transaction ? await transaction.get(ref) : await ref.get();
        return doc.exists ? doc.data() as T : undefined;
      },
      list: async <T extends Entity>(name: string, filter?: readonly [string, unknown]) => {
        const collection = this.collection(name);
        const query = filter ? collection.where(filter[0], '==', filter[1]) : collection;
        const result = transaction ? await transaction.get(query) : await query.get();
        return result.docs.map(doc => doc.data() as T);
      },
      activeReservations: async <T extends Entity>(zoneId?: string, userId?: string) => {
        let query = this.collection('parkingReservations').where('open', '==', true);
        if (zoneId) query = query.where('zoneId', '==', zoneId);
        if (userId) query = query.where('userId', '==', userId);
        const snapshot = transaction ? await transaction.get(query) : await query.get();
        return snapshot.docs.map(doc => doc.data() as T);
      },
      reservationHistory: async <T extends Entity>(userId: string | undefined, limit: number, before?: number) => {
        const collection = this.collection('parkingReservations');
        let query = userId ? collection.where('userId', '==', userId) : collection.orderBy('createdAt', 'desc');
        if (userId) query = query.orderBy('createdAt', 'desc');
        if (before !== undefined) query = query.startAfter(before);
        const snapshot = transaction ? await transaction.get(query.limit(limit)) : await query.limit(limit).get();
        return snapshot.docs.map(doc => doc.data() as T);
      },
    };
  }
  get<T extends Entity>(name: string, id: string) { return this.reader().get<T>(name, id); }
  list<T extends Entity>(name: string, filter?: readonly [string, unknown]) { return this.reader().list<T>(name, filter); }
  activeReservations<T extends Entity>(zoneId?: string, userId?: string) { return this.reader().activeReservations<T>(zoneId, userId); }
  reservationHistory<T extends Entity>(userId: string | undefined, limit: number, before?: number) {
    return this.reader().reservationHistory<T>(userId, limit, before);
  }
  atomic<T>(callback: (writer: Writer) => Promise<T>) {
    return this.db.runTransaction(async transaction => {
      const pending: [string, Entity][] = [];
      const result = await callback({ ...this.reader(transaction), put: (name, value) => pending.push([name, value]) });
      for (const [name, value] of pending) {
        transaction.set(this.collection(name).doc(value.id), value);
        if (name === 'parkingZones') {
          const zone = value as Entity & { zone: { approved: boolean } };
          transaction.set(this.collection('parkingZoneUpdates').doc(value.id), {
            approved: zone.zone.approved,
            changedAt: Date.now(),
          });
        }
      }
      return result;
    });
  }
}
