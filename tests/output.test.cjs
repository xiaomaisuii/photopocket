const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '../extension');
const asset = {
  href: 'https://scontent-lax1.cdninstagram.com/clips/movie.mp4',
  filename: 'movie.mp4', kind: 'video'
};
const item = {
  code: 'AbC12', url: asset.href, date: '2025-03-12', kind: 'video',
  author: 'Photographer', mediaId: '734', time: '11:03:02', index: 2
};

function load(chrome = {}, globals = {}, extraScripts = []) {
  const context = vm.createContext({ URL, Blob, TextEncoder, chrome, setInterval, clearInterval, ...globals });
  for (const script of ['media.js', 'archive.js', 'output.js', ...extraScripts]) {
    const source = path.join(root, script);
    if (fs.existsSync(source)) vm.runInContext(fs.readFileSync(source, 'utf8'), context, { filename: script });
  }
  return { output: context.PhotoPocketOutput, archive: context.PhotoPocketArchive };
}

test('uses the plain profile name in default paths and preserves the other settings', () => {
  const { output } = load();
  assert.equal(typeof output?.pathFor, 'function');
  assert.equal(output.pathFor(item, asset, undefined, 'sample_creator', 2), 'Instagram/sample_creator/AbC12/movie.mp4');
  const settings = { folder: '', profileFolders: false, postFolders: false, naming: 'sequence' };
  assert.equal(output.pathFor(item, asset, settings, '', 9), 'AbC12_009.mp4');
});

test('uses the requested group order and formats template values', () => {
  const { output } = load();
  assert.equal(typeof output?.pathFor, 'function');
  const settings = {
    folder: '', groups: ['date', 'type', 'author', 'post'], naming: 'template',
    template: '{author}-{mediaId}-{time}-{type}-{date}-{index}-{name}'
  };
  assert.equal(output.pathFor(item, asset, settings, '', 2),
    '2025-03-12/video/photographer/photographer-734-11-03-02-video-2025-03-12-002-movie.mp4');
});

test('can name a file by the download time independently of its publication time', () => {
  const { output } = load();
  assert.equal(output.pathFor(item, asset, {
    folder: '', groups: [], naming: 'template', template: '{downloadTime}_{time}'
  }, '', 1, new Date('2026-12-07T14:30:00Z')), '2026-12-07_14-30-00_11-03-02.mp4');
});

test('rejects unsafe metadata, avoids reserved names, and falls back for missing values', () => {
  const { output } = load();
  assert.equal(typeof output?.pathFor, 'function');
  const settings = { folder: '', groups: ['date', 'author'], naming: 'template', template: '{mediaId}_{time}' };
  const untrusted = { ...item, author: '../author', date: '2025-02-31', mediaId: '../../x', time: '../x' };
  assert.equal(output.pathFor(untrusted, asset, settings, '', 2), 'unknown-date/unknown-author/AbC12_unknown-time.mp4');
  assert.equal(output.pathFor(item, asset, { folder: '', groups: [], naming: 'template', template: 'CON' }, '', 2), '_CON.mp4');
  assert.equal(output.pathFor({ ...item, code: '..' }, asset, {}, '', 1), null);
});

test('queues default downloads and preserves results by input index', async () => {
  const calls = [];
  const { output } = load({ downloads: { download: async (parameters) => (calls.push(parameters), 9) } });
  assert.equal(typeof output?.save, 'function');
  const result = await output.save([item, { ...item, url: 'https://example.com/movie.mp4' }]);
  assert.deepEqual([...result.queued], [true, false]);
  assert.deepEqual([...result.ids], [9, null]);
  assert.deepEqual([...result.saved], [false, false]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].conflictAction, 'uniquify');
});

test('requires exact media origin permission for ZIP without starting a Chrome download', async () => {
  let pending = { photoPocketPendingOrigins: ['https://instagram-other.fbcdn.net/*'] };
  const { output } = load({
    permissions: { contains: async () => false },
    storage: { session: { get: async () => pending, set: async (data) => { pending = data; } } },
    downloads: { download: async () => assert.fail('Missing permission must stop the save') }
  }, { navigator: { locks: { request: async (_, operation) => operation() } } });
  const result = await output.save([item], { format: 'zip' });
  assert.deepEqual([...result.queued], [false]);
  assert.deepEqual([...result.saved], [false]);
  assert.equal(result.action, "authorize-media");
  assert.match(result.error, /授权/);
  assert.deepEqual([...pending.photoPocketPendingOrigins].sort(), ['https://instagram-other.fbcdn.net/*', 'https://scontent-lax1.cdninstagram.com/*']);
  assert.equal(output.pendingOrigin('https://example.com/*'), false);
});

test('native folder writes skip existing files, including empty files', async () => {
  const { output } = load({}, { navigator: { locks: { request: async (_, operation) => operation() } } });
  const files = new Map([['movie.mp4', 'original'], ['movie (1).mp4', '']]);
  const directory = {
    async getFileHandle(name, { create } = {}) {
      if (!create && !files.has(name)) throw new DOMException('Missing', 'NotFoundError');
      if (!files.has(name)) files.set(name, '');
      return {
        getFile: async () => new File([files.get(name)], name),
        createWritable: async () => new WritableStream({ write: (bytes) => files.set(name, Buffer.from(bytes).toString()) })
      };
    }
  };
  const written = await output.writeFile(directory, 'movie.mp4', new Blob(['new']).stream());
  assert.equal(written, 'movie (2).mp4');
  assert.deepEqual([...files], [['movie.mp4', 'original'], ['movie (1).mp4', ''], ['movie (2).mp4', 'new']]);
});

test('normalizes localPath, joins paths across platforms, and reports lastPath on local saves', async () => {
  const { output } = load({}, { navigator: { locks: { request: async (_, operation) => operation() } } });
  assert.equal(output.normalize({}).showSavedPath, true);
  assert.equal(output.normalize({ showSavedPath: false }).showSavedPath, false);
  assert.equal(output.normalize({ destination: 'directory', localPath: '  /Users/me/Photos/  ' }).localPath, '/Users/me/Photos');
  assert.equal(output.normalize({ destination: 'directory', localPath: 'bad\npath' }).localPath, '');
  assert.equal(output.normalize({ destination: 'directory', localPath: '/' }).localPath, '/');
  assert.equal(output.joinLocalPath('/Users/me/Photos/', 'Photos', 'Instagram/a.jpg'), '/Users/me/Photos/Instagram/a.jpg');
  assert.equal(output.joinLocalPath('C:\\Users\\me\\Photos\\', 'Photos', 'Instagram/a.jpg'), 'C:\\Users\\me\\Photos\\Instagram\\a.jpg');
  assert.equal(output.joinLocalPath('', '审美照片', 'Instagram/a.jpg'), '审美照片/Instagram/a.jpg');

  const files = new Map();
  const rootHandle = {
    name: '审美照片',
    queryPermission: async () => 'granted',
    async getDirectoryHandle() { return this; },
    async getFileHandle(name, { create } = {}) {
      if (!create && !files.has(name)) throw new DOMException('Missing', 'NotFoundError');
      if (!files.has(name)) files.set(name, '');
      return {
        getFile: async () => new File([files.get(name)], name),
        createWritable: async () => new WritableStream({ write: (bytes) => files.set(name, Buffer.from(bytes).toString()) })
      };
    }
  };
  const sessionStore = {};
  const indexedDB = {
    open() {
      const request = {
        result: {
          close() {},
          transaction() {
            const tx = {
              objectStore: () => ({
                get() {
                  const getReq = { result: rootHandle };
                  queueMicrotask(() => tx.oncomplete?.());
                  return getReq;
                }
              })
            };
            return tx;
          }
        }
      };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    }
  };
  const withLocal = load({
    permissions: { contains: async () => true },
    storage: { session: { get: async () => ({}), set: async (data) => Object.assign(sessionStore, data) } }
  }, {
    AbortSignal,
    indexedDB,
    queueMicrotask,
    fetch: async () => new Response('img', { headers: { 'content-type': 'video/mp4' } }),
    navigator: { locks: { request: async (_, operation) => operation() } }
  });

  const savedRelative = await withLocal.output.save([item], { settings: { destination: 'directory', folder: '', postFolders: false } });
  assert.deepEqual([...savedRelative.saved], [true]);
  assert.equal(savedRelative.showSavedPath, true);
  assert.equal(savedRelative.lastPath, '审美照片/movie.mp4');
  assert.equal(sessionStore[withLocal.output.LAST_LOCAL_KEY], '审美照片/movie.mp4');

  const savedAbsolute = await withLocal.output.save([item], {
    settings: { destination: 'directory', localPath: '/Users/me/Pictures/审美照片/', folder: '', postFolders: false, showSavedPath: false }
  });
  assert.deepEqual([...savedAbsolute.saved], [true]);
  assert.equal(savedAbsolute.showSavedPath, false);
  assert.equal(savedAbsolute.lastPath, '/Users/me/Pictures/审美照片/movie (1).mp4');
  assert.equal(sessionStore[withLocal.output.LAST_LOCAL_KEY], '/Users/me/Pictures/审美照片/movie (1).mp4');
});

test('offscreen ZIP creates renamed entries for flat media with the same filename', async () => {
  let listener;
  const origin = 'chrome-extension://extension-id/';
  const source = { id: 'extension-id', url: `${origin}background.js` };
  const blobs = new Map();
  class TestURL extends URL {
    static createObjectURL(blob) {
      blobs.set(`blob:${origin}zip-id`, blob);
      return `blob:${origin}zip-id`;
    }

    static revokeObjectURL(url) { blobs.delete(url); }
  }
  load({ runtime: { id: 'extension-id', getURL: (path) => origin + path,
    onMessage: { addListener: (callback) => { listener = callback; } } } }, {
    URL: TestURL, AbortSignal, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      assert.equal(url, asset.href);
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      return new Response('media', { headers: { 'content-type': 'video/mp4' } });
    }
  }, ['archive-page.js']);
  const entries = [{ href: asset.href, path: 'movie.mp4', date: item.date }, { href: asset.href, path: 'movie.mp4', date: item.date }];
  const build = { type: 'photo-pocket:archive-build', entries, token: 'token', path: 'batch.zip' };
  const result = await new Promise((resolve) => listener(build, source, resolve));
  try {
    assert.equal(result.url, `blob:${origin}zip-id`);
    const zip = Buffer.from(await blobs.get(result.url).arrayBuffer());
    assert.ok(zip.includes('movie (1).mp4'));
  } finally {
    listener({ type: 'photo-pocket:archive-release', token: 'token' }, source, () => {});
  }
  assert.equal(blobs.size, 0);
});

test('ZIP uses standard UTF-8 store entries with matching offsets, sizes and CRC', async () => {
  const { archive } = load();
  assert.equal(typeof archive?.create, 'function');
  const zip = Buffer.from(await archive.create([
    { path: '图片/one.jpg', data: new Blob(['123456789']) },
    { path: 'video/two.mp4', data: new Blob(['two']) }
  ]).then((file) => file.arrayBuffer()));
  const end = zip.length - 22;
  const directory = zip.readUInt32LE(end + 16);
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt16LE(end + 10), 2);
  assert.equal(zip.readUInt32LE(directory), 0x02014b50);
  assert.equal(zip.readUInt32LE(directory + 16), 0xcbf43926);
  const nameLength = zip.readUInt16LE(directory + 28);
  assert.equal(zip.subarray(directory + 46, directory + 46 + nameLength).toString(), '图片/one.jpg');
  assert.equal(zip.readUInt16LE(directory + 8) & 0x0800, 0x0800);
  const secondEntry = directory + 46 + nameLength;
  const secondLocal = zip.readUInt32LE(secondEntry + 42);
  const secondData = secondLocal + 30 + zip.readUInt16LE(secondLocal + 26);
  assert.equal(zip.readUInt32LE(secondLocal), 0x04034b50);
  assert.equal(zip.subarray(secondData, secondData + zip.readUInt32LE(secondEntry + 24)).toString(), 'two');
  await assert.rejects(archive.create([{ path: '../outside', data: new Blob(['invalid']) }]), /ZIP/);
});
