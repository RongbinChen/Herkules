// Prisma-shaped stand-in for library route tests. Covers only the calls
// fileLibrary.js makes. Not a database.

function applySelect(row, select) {
  if (!row) return null;
  if (!select) return { ...row };
  const out = {};
  for (const [key, on] of Object.entries(select)) {
    if (on) out[key] = row[key];
  }
  return out;
}

function matches(row, where = {}) {
  for (const [key, value] of Object.entries(where)) {
    if (key === 'userId_nodeId') {
      if (row.userId !== value.userId || row.nodeId !== value.nodeId) return false;
      continue;
    }
    if (value === null) {
      if (row[key] != null) return false;
    } else if (row[key] !== value) return false;
  }
  return true;
}

export function createMemoryLibraryDb({ users = [] } = {}) {
  const userMap = new Map(users.map((user) => [user.id, user]));
  let nodeSeq = 1;
  let shareSeq = 1;
  const nodes = new Map();
  const shares = new Map();
  const stars = new Map();

  function hydrateNode(row, include) {
    const out = { ...row };
    if (!include) return out;
    if (include.uploadedBy) {
      const user = row.uploadedById ? userMap.get(row.uploadedById) : null;
      out.uploadedBy = user ? applySelect(user, include.uploadedBy.select) : null;
    }
    if (include.stars) {
      const userId = include.stars.where?.userId;
      out.stars = [...stars.values()].filter((star) => (
        star.nodeId === row.id && (userId == null || star.userId === userId)
      ));
    }
    if (include.shares) {
      const activeOnly = include.shares.where?.revokedAt === null;
      out.shares = [...shares.values()]
        .filter((share) => share.nodeId === row.id && (!activeOnly || share.revokedAt == null))
        .map((share) => (include.shares.select ? applySelect(share, include.shares.select) : { ...share }));
    }
    return out;
  }

  function hydrateShare(row, include) {
    const out = { ...row };
    if (!include) return out;
    if (include.createdBy) {
      const user = row.createdById ? userMap.get(row.createdById) : null;
      out.createdBy = user ? applySelect(user, include.createdBy.select) : null;
    }
    if (include.node) out.node = nodes.get(row.nodeId) ? { ...nodes.get(row.nodeId) } : null;
    return out;
  }

  return {
    libraryNode: {
      async findMany({ where, include } = {}) {
        return [...nodes.values()].filter((row) => matches(row, where)).map((row) => hydrateNode(row, include));
      },
      async findUnique({ where, include, select } = {}) {
        const row = where?.id != null
          ? nodes.get(where.id)
          : [...nodes.values()].find((item) => matches(item, where));
        if (!row) return null;
        return hydrateNode(applySelect(row, select), include);
      },
      async findFirst({ where, include } = {}) {
        const row = [...nodes.values()].find((item) => matches(item, where));
        return row ? hydrateNode(row, include) : null;
      },
      async create({ data, include } = {}) {
        if ([...nodes.values()].some((row) => row.folderKey === data.folderKey && row.name === data.name)) {
          const err = new Error('unique');
          err.code = 'P2002';
          throw err;
        }
        const row = {
          id: nodeSeq++,
          kind: data.kind,
          name: data.name,
          folderKey: data.folderKey,
          parentId: data.parentId ?? null,
          storedName: data.storedName ?? null,
          mimeType: data.mimeType ?? null,
          size: data.size ?? null,
          uploadedById: data.uploadedById ?? null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        nodes.set(row.id, row);
        return hydrateNode(row, include);
      },
      async update({ where, data, include } = {}) {
        const row = nodes.get(where.id);
        if (!row) throw new Error('not found');
        if (data.name && [...nodes.values()].some((item) => (
          item.id !== row.id && item.folderKey === (data.folderKey || row.folderKey) && item.name === data.name
        ))) {
          const err = new Error('unique');
          err.code = 'P2002';
          throw err;
        }
        Object.assign(row, data, { updatedAt: new Date() });
        return hydrateNode(row, include);
      },
      async delete({ where } = {}) {
        const row = nodes.get(where.id);
        if (!row) throw new Error('not found');
        nodes.delete(where.id);
        return { ...row };
      },
    },
    libraryShare: {
      async findMany({ where, include } = {}) {
        return [...shares.values()].filter((row) => matches(row, where)).map((row) => hydrateShare(row, include));
      },
      async findUnique({ where, include } = {}) {
        const row = where?.id != null
          ? shares.get(where.id)
          : [...shares.values()].find((item) => matches(item, where));
        return row ? hydrateShare(row, include) : null;
      },
      async create({ data, include } = {}) {
        const row = {
          id: shareSeq++,
          nodeId: data.nodeId,
          token: data.token,
          createdById: data.createdById ?? null,
          revokedAt: null,
          expiresAt: data.expiresAt ?? null,
          createdAt: new Date(),
        };
        shares.set(row.id, row);
        return hydrateShare(row, include);
      },
      async update({ where, data } = {}) {
        const row = shares.get(where.id);
        if (!row) throw new Error('not found');
        Object.assign(row, data);
        return { ...row };
      },
      async deleteMany({ where } = {}) {
        let count = 0;
        for (const [id, row] of shares) {
          if (matches(row, where)) {
            shares.delete(id);
            count += 1;
          }
        }
        return { count };
      },
    },
    libraryStar: {
      async findUnique({ where } = {}) {
        const key = where?.userId_nodeId;
        if (!key) return null;
        return stars.get(`${key.userId}:${key.nodeId}`) || null;
      },
      async create({ data } = {}) {
        const row = { userId: data.userId, nodeId: data.nodeId, createdAt: new Date() };
        stars.set(`${row.userId}:${row.nodeId}`, row);
        return { ...row };
      },
      async delete({ where } = {}) {
        const key = where?.userId_nodeId;
        const id = `${key.userId}:${key.nodeId}`;
        const row = stars.get(id);
        if (!row) throw new Error('not found');
        stars.delete(id);
        return { ...row };
      },
      async deleteMany({ where } = {}) {
        let count = 0;
        for (const [id, row] of stars) {
          if (matches(row, where)) {
            stars.delete(id);
            count += 1;
          }
        }
        return { count };
      },
    },
  };
}
