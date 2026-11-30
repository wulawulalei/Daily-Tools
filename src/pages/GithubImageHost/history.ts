import type { UploadedImage } from './github';

export type UploadRecord = UploadedImage & {
  id: string;
  owner: string;
  repo: string;
  branch: string;
  fileName: string;
  fileSize: number;
  createdAt: number;
};

const DATABASE_NAME = 'daily-tools';
const DATABASE_VERSION = 1;
const STORE_NAME = 'github-image-uploads';

let databasePromise: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (!('indexedDB' in globalThis)) {
    return Promise.reject(new Error('当前浏览器不支持上传记录'));
  }

  databasePromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt');
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        databasePromise = undefined;
      };
      resolve(database);
    };
    request.onerror = () => {
      databasePromise = undefined;
      reject(request.error ?? new Error('上传记录数据库打开失败'));
    };
  });

  return databasePromise;
}

export async function listUploadRecords(): Promise<UploadRecord[]> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readonly');
    const request = transaction.objectStore(STORE_NAME).getAll();
    request.onsuccess = () => {
      const records = request.result as UploadRecord[];
      resolve(records.sort((left, right) => right.createdAt - left.createdAt));
    };
    request.onerror = () => {
      reject(request.error ?? new Error('上传记录读取失败'));
    };
  });
}

async function writeRecord(
  action: (store: IDBObjectStore) => void,
): Promise<void> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    action(transaction.objectStore(STORE_NAME));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => {
      reject(transaction.error ?? new Error('上传记录保存失败'));
    };
    transaction.onabort = () => {
      reject(transaction.error ?? new Error('上传记录操作已取消'));
    };
  });
}

export function saveUploadRecord(record: UploadRecord): Promise<void> {
  return writeRecord((store) => store.put(record));
}

export function deleteUploadRecord(id: string): Promise<void> {
  return writeRecord((store) => store.delete(id));
}
