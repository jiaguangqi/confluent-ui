import type { Queryable } from "../../db/pool.js";
import { hashPassword, verifyPassword } from "./password.js";

type TransactionClient = Queryable & { release: () => void };
type TransactionPool = Queryable & { connect: () => Promise<TransactionClient> };

export type AuthPrincipal = {
  userId: string;
  username: string;
  displayName: string;
  roles: string[];
  roleNames: string[];
  permissions: string[];
};

export type RbacUserInput = {
  username: string;
  displayName: string;
  password?: string;
  status: "active" | "disabled";
  roles: string[];
};

function text(value: unknown) { return String(value ?? "").trim(); }
function strings(value: unknown) { return Array.isArray(value) ? value.map(text).filter(Boolean) : []; }

function managedUser(row: Record<string, unknown>) {
  return {
    id:text(row.id),username:text(row.username),displayName:text(row.display_name),
    status:text(row.status),roles:strings(row.roles),createdAt:row.created_at,updatedAt:row.updated_at
  };
}

export function createAuthRepository(pool: TransactionPool) {
  async function readManagedUser(client: Queryable, id: string) {
    const result = await client.query(`SELECT u.id::text,u.username,u.display_name,u.status,u.created_at,u.updated_at,
      COALESCE(array_agg(DISTINCT r.slug) FILTER (WHERE r.slug IS NOT NULL),'{}') AS roles
      FROM users u LEFT JOIN user_roles ur ON ur.user_id=u.id LEFT JOIN rbac_roles r ON r.id=ur.role_id
      WHERE u.id=$1 GROUP BY u.id`, [id]);
    return result.rows[0] ? managedUser(result.rows[0]) : null;
  }

  async function resolveByUsername(username: string): Promise<AuthPrincipal | null> {
    const result = await pool.query(`SELECT u.id::text,u.username,u.display_name,u.status,
      COALESCE(array_agg(DISTINCT r.slug) FILTER (WHERE r.slug IS NOT NULL),'{}') AS roles,
      COALESCE(array_agg(DISTINCT r.name) FILTER (WHERE r.name IS NOT NULL),'{}') AS role_names,
      COALESCE(array_agg(DISTINCT p.key) FILTER (WHERE p.key IS NOT NULL),'{}') AS permissions
      FROM users u
      LEFT JOIN user_roles ur ON ur.user_id=u.id
      LEFT JOIN rbac_roles r ON r.id=ur.role_id
      LEFT JOIN role_permissions rp ON rp.role_id=r.id
      LEFT JOIN permissions p ON p.id=rp.permission_id
      WHERE u.username=$1
      GROUP BY u.id,u.username,u.display_name,u.status`, [username]);
    const row = result.rows[0];
    if (!row || row.status !== "active") return null;
    return {
      userId:text(row.id), username:text(row.username), displayName:text(row.display_name),
      roles:strings(row.roles), roleNames:strings(row.role_names), permissions:strings(row.permissions)
    };
  }

  async function replaceRoles(client: Queryable, userId: string, roleSlugs: string[]) {
    const unique = [...new Set(roleSlugs)];
    const roles = unique.length
      ? await client.query("SELECT id::text,slug FROM rbac_roles WHERE slug=ANY($1::text[])", [unique])
      : { rows: [] };
    const found = new Set(roles.rows.map((row) => text(row.slug)));
    const missing = unique.filter((slug) => !found.has(slug));
    if (missing.length) throw Object.assign(new Error(`角色不存在：${missing.join("、")}`), { code:"RBAC_ROLE_NOT_FOUND", missing });
    await client.query("DELETE FROM user_roles WHERE user_id=$1", [userId]);
    for (const role of roles.rows) {
      await client.query("INSERT INTO user_roles (user_id,role_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [userId,role.id]);
    }
  }

  async function activeAdminCount(client: Queryable, excludingUserId = "") {
    const result = await client.query(`SELECT count(DISTINCT u.id) AS count FROM users u
      JOIN user_roles ur ON ur.user_id=u.id JOIN rbac_roles r ON r.id=ur.role_id
      WHERE u.status='active' AND r.slug='platform-admin' AND ($1='' OR u.id::text<>$1)`, [excludingUserId]);
    return Number(result.rows[0]?.count || 0);
  }

  return {
    resolveByUsername,

    async bootstrapAdmin(username: string, passwordHash: string) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const user = await client.query(`INSERT INTO users (username,password_hash,display_name,status)
          VALUES ($1,$2,$1,'active') ON CONFLICT (username) DO UPDATE SET
          username=EXCLUDED.username RETURNING id::text`, [username,passwordHash]);
        const role = await client.query("SELECT id::text FROM rbac_roles WHERE slug='platform-admin'");
        if (!role.rows[0]) throw new Error("平台管理员角色未初始化");
        await client.query("INSERT INTO user_roles (user_id,role_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [user.rows[0]?.id,role.rows[0].id]);
        await client.query("COMMIT");
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },

    async authenticate(username: string, password: string) {
      const result = await pool.query("SELECT password_hash,status FROM users WHERE username=$1", [username]);
      const row = result.rows[0];
      if (!row || row.status !== "active" || !verifyPassword(password,text(row.password_hash))) return null;
      return resolveByUsername(username);
    },

    async listUsers() {
      const result = await pool.query(`SELECT u.id::text,u.username,u.display_name,u.status,u.created_at,u.updated_at,
        COALESCE(array_agg(DISTINCT r.slug) FILTER (WHERE r.slug IS NOT NULL),'{}') AS roles
        FROM users u LEFT JOIN user_roles ur ON ur.user_id=u.id LEFT JOIN rbac_roles r ON r.id=ur.role_id
        GROUP BY u.id ORDER BY u.username`);
      return result.rows.map(managedUser);
    },

    async listRoles() {
      const result = await pool.query(`SELECT r.id::text,r.slug,r.name,r.description,
        COALESCE(array_agg(DISTINCT p.key) FILTER (WHERE p.key IS NOT NULL),'{}') AS permissions
        FROM rbac_roles r LEFT JOIN role_permissions rp ON rp.role_id=r.id LEFT JOIN permissions p ON p.id=rp.permission_id
        GROUP BY r.id ORDER BY r.slug`);
      return result.rows.map((row) => ({ id:text(row.id),slug:text(row.slug),name:text(row.name),description:text(row.description),permissions:strings(row.permissions) }));
    },

    async createUser(input: RbacUserInput) {
      if (!input.password) throw Object.assign(new Error("新用户必须设置密码"), { code:"RBAC_PASSWORD_REQUIRED" });
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await client.query(`INSERT INTO users (username,password_hash,display_name,status)
          VALUES ($1,$2,$3,$4) RETURNING id::text`, [input.username,hashPassword(input.password),input.displayName,input.status]);
        const userId=text(result.rows[0]?.id);
        await replaceRoles(client,userId,input.roles);
        await client.query("COMMIT");
        return readManagedUser(client,userId);
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },

    async updateUser(id: string, input: RbacUserInput) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const existing = await client.query("SELECT username,status FROM users WHERE id=$1 FOR UPDATE", [id]);
        if (!existing.rows[0]) { await client.query("ROLLBACK"); return null; }
        const removesAdmin = input.status !== "active" || !input.roles.includes("platform-admin");
        if (removesAdmin && await activeAdminCount(client,id) === 0) {
          throw Object.assign(new Error("至少保留一个启用的平台管理员"), { code:"RBAC_LAST_ADMIN" });
        }
        await client.query(`UPDATE users SET username=$2,display_name=$3,status=$4,
          password_hash=CASE WHEN $5='' THEN password_hash ELSE $5 END,updated_at=now() WHERE id=$1`,
          [id,input.username,input.displayName,input.status,input.password ? hashPassword(input.password) : ""]);
        await replaceRoles(client,id,input.roles);
        await client.query("COMMIT");
        return readManagedUser(client,id);
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    }
  };
}

export type AuthRepository = ReturnType<typeof createAuthRepository>;
