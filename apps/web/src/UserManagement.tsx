import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createUser, listUsers, updateUser, type AuthUser, type ManagedUser, type UserRole } from "./lib/api";


export function UserManagement({ user }: { user: AuthUser | null }) {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [username, setUsername] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRole>("AUDITOR");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (user?.role !== "ADMIN") return;
    setLoading(true);
    try { setUsers(await listUsers()); setError(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Gagal memuat pengguna."); }
    finally { setLoading(false); }
  }, [user]);

  useEffect(() => { void refresh(); }, [refresh]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true); setError(null); setNotice(null);
    try {
      const created = await createUser({ username, fullName, password, role });
      setUsers((current) => [...current, created]);
      setUsername(""); setFullName(""); setPassword(""); setRole("AUDITOR");
      setNotice(`Pengguna ${created.fullName} berhasil dibuat.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Pengguna gagal dibuat."); }
    finally { setSaving(false); }
  }

  async function changeUser(target: ManagedUser, patch: { role?: UserRole; active?: boolean }) {
    setError(null); setNotice(null);
    try {
      const updated = await updateUser(target.userId, patch);
      setUsers((current) => current.map((item) => item.userId === updated.userId ? updated : item));
      setNotice(`Akun ${updated.username} berhasil diperbarui.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Akun gagal diperbarui."); }
  }

  if (!user) return <div className="section-card review-readonly-notice">Login diperlukan untuk mengelola pengguna.</div>;
  if (user.role !== "ADMIN") return <div className="section-card review-readonly-notice">Hanya Admin yang dapat melihat dan mengelola akun pengguna.</div>;

  return (
    <section className="user-management">
      <div className="user-management-heading"><div><h2>User Management</h2><p>Kelola akun, role, dan akses Human Review.</p></div><button className="button secondary small" onClick={() => void refresh()} disabled={loading}>{loading ? "Memuat..." : "↻ Refresh"}</button></div>
      {error && <div className="notice error">{error}</div>}{notice && <div className="notice success">{notice}</div>}
      <form className="section-card user-create-form" onSubmit={(event) => void submit(event)}>
        <div className="card-heading"><div><h3>Tambah pengguna</h3><p>Password minimal 12 karakter.</p></div></div>
        <div className="user-form-grid">
          <label><span>Nama lengkap</span><input value={fullName} onChange={(event) => setFullName(event.target.value)} required minLength={2} maxLength={120} placeholder="Nama pengguna" /></label>
          <label><span>Username</span><input value={username} onChange={(event) => setUsername(event.target.value)} required minLength={3} maxLength={40} pattern="[a-zA-Z0-9._-]+" placeholder="username" /></label>
          <label><span>Password awal</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={12} autoComplete="new-password" placeholder="Minimal 12 karakter" /></label>
          <label><span>Role</span><select value={role} onChange={(event) => setRole(event.target.value as UserRole)}><option value="AUDITOR">Auditor</option><option value="SUPERVISOR">Supervisor</option><option value="ADMIN">Admin</option></select></label>
        </div>
        <button className="button primary" type="submit" disabled={saving || password.length < 12}>{saving ? "Membuat akun..." : "＋ Buat pengguna"}</button>
      </form>
      <div className="section-card user-list-card">
        <div className="card-heading"><div><h3>Pengguna terdaftar</h3><p>{users.length} akun</p></div></div>
        <div className="user-list">
          {users.map((item) => <div className={`user-row ${item.active ? "" : "inactive"}`} key={item.userId}>
            <div className="user-row-main"><span className="user-avatar-mini">{item.fullName.split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("")}</span><div><strong>{item.fullName}</strong><small>@{item.username} · {item.userId}</small><small>Login terakhir: {item.lastLoginAt ? new Date(item.lastLoginAt).toLocaleString("id-ID") : "Belum pernah"}</small></div></div>
            <div className="user-row-actions"><select aria-label={`Role ${item.username}`} value={item.role} onChange={(event) => void changeUser(item, { role: event.target.value as UserRole })} disabled={!item.active || item.userId === user.userId}><option value="ADMIN">Admin</option><option value="SUPERVISOR">Supervisor</option><option value="AUDITOR">Auditor</option></select><button className={`button small ${item.active ? "secondary" : "primary"}`} onClick={() => void changeUser(item, { active: !item.active })} disabled={item.userId === user.userId}>{item.active ? "Nonaktifkan" : "Aktifkan"}</button></div>
            <span className={`status-pill ${item.active ? "green" : "gray"}`}>{item.active ? "Aktif" : "Nonaktif"}</span>
          </div>)}
          {!users.length && !loading && <p className="muted">Belum ada pengguna.</p>}
        </div>
      </div>
      <div className="review-role-reference section-card"><h3>Hak akses role</h3><div><strong>Admin</strong><span>Kelola akun, lihat semua kasus, dan mencatat keputusan manual.</span></div><div><strong>Supervisor</strong><span>Lihat semua kasus dan mencatat keputusan manual.</span></div><div><strong>Auditor</strong><span>Lihat kasus dan riwayat keputusan; tidak dapat mengubah keputusan.</span></div></div>
    </section>
  );
}
