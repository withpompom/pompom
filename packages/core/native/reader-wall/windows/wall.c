/* Pompom's reader wall on Windows (docs/picture-reader-plan.md, section 2 item 2, section 3 step 3).
 *
 *   pompom-wall --grant  [--rx PATH]... [--ro PATH]...        at install: the profiles, the grants
 *   pompom-wall --remove [--rx PATH]... [--ro PATH]...        at uninstall: grants and profiles gone
 *   pompom-wall --revoke [--rx PATH]... [--ro PATH]...        these paths only: profiles stay, for
 *                                                             a version that may be running; 126
 *                                                             if any grant could not be taken away
 *   pompom-wall [--mem MB] [--rx PATH]... [--ro PATH]... -- PROGRAM ARGS...
 *
 * Runs PROGRAM (Node, running the picture reader) as a less privileged AppContainer (LPAC) whose
 * only capability is reading the system registry (without it Winsock, so Node, cannot start),
 * inside a Job object: one process, a memory cap (1 GB), the UI limits, and the process ended when
 * this helper ends. It reaches only what was granted to its AppContainer: read and execute on
 * --rx (Node's program, the reader's bundle and native packages), read on --ro (the models).
 * Nothing of the user's: each picture comes over the reader's input. Grants are made at install
 * (--grant) and checked at each start, made again only where missing. The one place it may write
 * is its AppContainer's own folder.
 *
 * There are a few AppContainers, each used by one run at a time (a named mutex for this person
 * across their sessions, freed if a helper dies), so its folder is emptied with no reader running
 * in it: before every run it is emptied through held folders and opens relative to them, never
 * following a link, and checked to be, and the profile is then deleted and made again, so nothing
 * a reader left on the folder itself or in its registry reaches the next. A folder that will not
 * empty is not used (Codex review and recheck). Only the standard handles reach the reader, and a
 * few names of the environment (below).
 *
 * The helper stays the reader's parent and holds its Job. The reader owns the standard input and
 * output, so the helper takes its commands on a fourth descriptor (Node's stdio[3], a pipe), which
 * it requires, one line each: `budget <ms> <id>` sets the Job's user-time limit for the picture
 * starting (setting it starts the count again; 0 removes it) and answers `ok <id>` on the same
 * pipe, so no picture starts before its limit stands. Past it the Job ends the reader. If the pipe
 * closes (Pompom has gone) the Job ends the reader too.
 *
 * Exit codes of its own: 2 for bad arguments, 120 when the Job ended the reader past its budget,
 * 121 when the reader reached its memory cap, 122 when none of its AppContainers is free and
 * empty, 125 when no AppContainer can be made here (the reader then does not run and Pompom says
 * why), 126 when a step failed. Otherwise PROGRAM's.
 * Built with `zig cc -target x86_64-windows-gnu -municode -O2 wall.c -luserenv -ladvapi32
 * -luser32 -lole32` until the release workflow's MSVC build replaces it. */
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#include <windows.h>
#include <winternl.h>
#include <aclapi.h>
#include <io.h>
#include <sddl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <userenv.h>
#include <wchar.h>

/* Which source this was built from: the bundle refuses a helper that does not say this one's sum
 * (scripts/bundle/reader.ts), so a stale or substituted helper never ships as the wall. */
#ifndef POMPOM_WALL_SOURCE
#define POMPOM_WALL_SOURCE "unknown"
#endif
#if defined(__GNUC__)
__attribute__((used))
#endif
static const char pompom_wall_source[] = "pompom-wall-source:" POMPOM_WALL_SOURCE;

#ifndef PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT
#define PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT 0x01
#endif
#ifndef PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY
#define PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY \
  ProcThreadAttributeValue(15, FALSE, TRUE, FALSE)
#endif
#ifndef PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY
#define PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY ProcThreadAttributeValue(14, FALSE, TRUE, FALSE)
#endif
#ifndef PROCESS_CREATION_CHILD_PROCESS_RESTRICTED
#define PROCESS_CREATION_CHILD_PROCESS_RESTRICTED 0x01
#endif

/* The AppContainers' names, Pompom.Reader.0 to .3: a profile is per user, so one set each. */
#define SLOTS 4
static void slot_name(wchar_t out[32], int slot) { _snwprintf(out, 31, L"Pompom.Reader.%d", slot); out[31] = 0; }
#define MOST_PATHS 64
/* Nesting past this in the AppContainer's folder means something made it on purpose. */
#define MOST_DEPTH 128
#define LISTING_BYTES (64 * 1024)
#define RIGHTS_RX (FILE_GENERIC_READ | FILE_GENERIC_EXECUTE)
#define RIGHTS_RO (FILE_GENERIC_READ)

static void fail(const char *what, DWORD e) {
  fprintf(stderr, "pompom-wall: %s failed: %lu\n", what, e);
  ExitProcess(126);
}

/* The AppContainer's SID, its profile made if there is none. NULL where no AppContainer can be
 * made here at all. */
static PSID container(const wchar_t *name) {
  PSID sid = NULL;
  HRESULT hr = CreateAppContainerProfile(name, L"Pompom's picture reader",
                                         L"Reads the words in pictures for Pompom", NULL, 0, &sid);
  if (hr == HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS))
    hr = DeriveAppContainerSidFromAppContainerName(name, &sid);
  return SUCCEEDED(hr) ? sid : NULL;
}

static BOOL is_file(const wchar_t *path) {
  DWORD a = GetFileAttributesW(path);
  return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
}

/* Whether `path`'s own access list already allows `sid` all of `rights`, for a folder inherited by
 * what is beneath it. */
static BOOL has_grant(PSID sid, const wchar_t *path, DWORD rights) {
  PACL dacl = NULL;
  PSECURITY_DESCRIPTOR sd = NULL;
  if (GetNamedSecurityInfoW(path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, NULL, NULL, &dacl,
                            NULL, &sd))
    return FALSE;
  BOOL found = FALSE;
  DWORD inherit = is_file(path) ? 0 : CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE;
  for (DWORD k = 0; dacl && k < dacl->AceCount && !found; k++) {
    ACE_HEADER *h;
    if (!GetAce(dacl, k, (void **)&h) || h->AceType != ACCESS_ALLOWED_ACE_TYPE) continue;
    ACCESS_ALLOWED_ACE *a = (ACCESS_ALLOWED_ACE *)h;
    found = EqualSid((PSID)&a->SidStart, sid) && (a->Mask & rights) == rights &&
            (h->AceFlags & inherit) == inherit;
  }
  LocalFree(sd);
  return found;
}

/* Grant (or, with REVOKE_ACCESS, take away) `rights` on `path` and beneath it to `sid` alone. */
static DWORD set_grant(PSID sid, const wchar_t *path, DWORD rights, ACCESS_MODE mode) {
  PACL old = NULL, neu = NULL;
  PSECURITY_DESCRIPTOR sd = NULL;
  DWORD e = GetNamedSecurityInfoW(path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, NULL, NULL,
                                  &old, NULL, &sd);
  if (e) return e;
  EXPLICIT_ACCESSW ea = {0};
  ea.grfAccessPermissions = rights;
  ea.grfAccessMode = mode;
  ea.grfInheritance = is_file(path) ? NO_INHERITANCE : SUB_CONTAINERS_AND_OBJECTS_INHERIT;
  ea.Trustee.TrusteeForm = TRUSTEE_IS_SID;
  ea.Trustee.TrusteeType = TRUSTEE_IS_WELL_KNOWN_GROUP;
  ea.Trustee.ptstrName = (LPWSTR)sid;
  e = SetEntriesInAclW(1, &ea, old, &neu);
  if (!e)
    e = SetNamedSecurityInfoW((LPWSTR)path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, NULL, NULL,
                              neu, NULL);
  LocalFree(neu);
  LocalFree(sd);
  return e;
}

/* The window station and desktop the reader's Node needs to start under LPAC and the UI limits
 * (without them a DLL fails to initialise, 0xC0000142). Granted for this session's objects. */
static void grant_object(PSID sid, HANDLE h, DWORD rights) {
  PACL old = NULL, neu = NULL;
  PSECURITY_DESCRIPTOR sd = NULL;
  if (GetSecurityInfo(h, SE_WINDOW_OBJECT, DACL_SECURITY_INFORMATION, NULL, NULL, &old, NULL, &sd))
    return;
  EXPLICIT_ACCESSW ea = {0};
  ea.grfAccessPermissions = rights;
  ea.grfAccessMode = GRANT_ACCESS;
  ea.grfInheritance = NO_INHERITANCE;
  ea.Trustee.TrusteeForm = TRUSTEE_IS_SID;
  ea.Trustee.TrusteeType = TRUSTEE_IS_WELL_KNOWN_GROUP;
  ea.Trustee.ptstrName = (LPWSTR)sid;
  if (!SetEntriesInAclW(1, &ea, old, &neu))
    SetSecurityInfo(h, SE_WINDOW_OBJECT, DACL_SECURITY_INFORMATION, NULL, NULL, neu, NULL);
  LocalFree(neu);
  LocalFree(sd);
}

/* A folder held open: FALSE-like INVALID_HANDLE_VALUE if it is not a real folder. */
static HANDLE hold_folder(const wchar_t *path) {
  HANDLE h = CreateFileW(path, FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES,
                         FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING,
                         FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  if (h == INVALID_HANDLE_VALUE) return h;
  FILE_ATTRIBUTE_TAG_INFO t;
  if (!GetFileInformationByHandleEx(h, FileAttributeTagInfo, &t, sizeof t) ||
      !(t.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) ||
      (t.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) {
    CloseHandle(h);
    return INVALID_HANDLE_VALUE;
  }
  return h;
}

static BOOL dot(const FILE_ID_BOTH_DIR_INFO *e) {
  return (e->FileNameLength == 2 && e->FileName[0] == L'.') ||
         (e->FileNameLength == 4 && e->FileName[0] == L'.' && e->FileName[1] == L'.');
}

typedef NTSTATUS(NTAPI *NtOpen)(PHANDLE, ACCESS_MASK, POBJECT_ATTRIBUTES, PIO_STATUS_BLOCK, ULONG,
                                ULONG);
#define NT_OPEN_REPARSE 0x00200000 /* FILE_OPEN_REPARSE_POINT: the link itself */
#define NT_BACKUP 0x00004000       /* FILE_OPEN_FOR_BACKUP_INTENT: a folder too */
#define NT_SYNC 0x00000020         /* FILE_SYNCHRONOUS_IO_NONALERT */

/* The child named in `e` of the held folder `dir`, opened as itself and by that name alone: a
 * handle opened by file id cannot delete, having no name to delete (Codex recheck). */
static HANDLE open_child(HANDLE dir, const FILE_ID_BOTH_DIR_INFO *e) {
  static NtOpen nt;
  if (!nt) nt = (NtOpen)(void *)GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtOpenFile");
  if (!nt) return INVALID_HANDLE_VALUE;
  UNICODE_STRING name;
  name.Length = name.MaximumLength = (USHORT)e->FileNameLength;
  name.Buffer = (PWSTR)e->FileName;
  OBJECT_ATTRIBUTES oa;
  memset(&oa, 0, sizeof oa);
  oa.Length = sizeof oa;
  oa.RootDirectory = dir;
  oa.ObjectName = &name;
  IO_STATUS_BLOCK io;
  HANDLE h = INVALID_HANDLE_VALUE;
  NTSTATUS st = nt(&h,
                   DELETE | FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES | FILE_WRITE_ATTRIBUTES |
                       SYNCHRONIZE,
                   &oa, &io, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                   NT_OPEN_REPARSE | NT_BACKUP | NT_SYNC);
  return st >= 0 ? h : INVALID_HANDLE_VALUE;
}

/* Everything beneath the held folder `dir` deleted, and TRUE only when nothing is left. It walks by
 * handles, each child opened relative to its held folder, never by a whole path, so nothing is too
 * long for it, and as itself: a junction or a symbolic link is removed as a link and never gone
 * through. No reader is
 * running in the folder (its slot's mutex), but a link a reader left is still only a link. */
static BOOL empty_held(HANDLE dir, int depth) {
  if (depth > MOST_DEPTH) return FALSE;
  BYTE *list = HeapAlloc(GetProcessHeap(), 0, LISTING_BYTES);
  if (!list) return FALSE;
  BOOL ok = TRUE;
  FILE_INFO_BY_HANDLE_CLASS kind = FileIdBothDirectoryRestartInfo;
  while (GetFileInformationByHandleEx(dir, kind, list, LISTING_BYTES)) {
    kind = FileIdBothDirectoryInfo;
    for (BYTE *at = list;;) {
      FILE_ID_BOTH_DIR_INFO *e = (FILE_ID_BOTH_DIR_INFO *)at;
      if (!dot(e)) {
        HANDLE c = open_child(dir, e);
        FILE_ATTRIBUTE_TAG_INFO t;
        if (c == INVALID_HANDLE_VALUE) {
          ok = FALSE;
        } else {
          if (!GetFileInformationByHandleEx(c, FileAttributeTagInfo, &t, sizeof t)) {
            ok = FALSE;
          } else {
            if ((t.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) &&
                !(t.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) && !empty_held(c, depth + 1))
              ok = FALSE;
            if (t.FileAttributes & FILE_ATTRIBUTE_READONLY) {
              FILE_BASIC_INFO b = {0};
              b.FileAttributes = (t.FileAttributes & ~FILE_ATTRIBUTE_READONLY)
                                     ? (t.FileAttributes & ~FILE_ATTRIBUTE_READONLY)
                                     : FILE_ATTRIBUTE_NORMAL;
              SetFileInformationByHandle(c, FileBasicInfo, &b, sizeof b);
            }
            FILE_DISPOSITION_INFO d = {TRUE};
            if (!SetFileInformationByHandle(c, FileDispositionInfo, &d, sizeof d)) ok = FALSE;
          }
          CloseHandle(c);
        }
      }
      if (!e->NextEntryOffset) break;
      at += e->NextEntryOffset;
    }
  }
  if (GetLastError() != ERROR_NO_MORE_FILES) ok = FALSE;
  /* Listed again from the start: anything left means the folder is not empty. */
  if (ok && GetFileInformationByHandleEx(dir, FileIdBothDirectoryRestartInfo, list, LISTING_BYTES)) {
    for (BYTE *at = list;;) {
      FILE_ID_BOTH_DIR_INFO *e = (FILE_ID_BOTH_DIR_INFO *)at;
      if (!dot(e)) ok = FALSE;
      if (!e->NextEntryOffset) break;
      at += e->NextEntryOffset;
    }
  }
  HeapFree(GetProcessHeap(), 0, list);
  return ok;
}

/* The AppContainer's own folder, the one place it may write, emptied; TRUE only if it now is. */
static BOOL empty_own_folder(PSID sid) {
  wchar_t *s = NULL, *folder = NULL;
  BOOL ok = FALSE;
  if (!ConvertSidToStringSidW(sid, &s)) return FALSE;
  if (SUCCEEDED(GetAppContainerFolderPath(s, &folder)) && folder) {
    HANDLE held = hold_folder(folder);
    if (held != INVALID_HANDLE_VALUE) {
      ok = empty_held(held, 0);
      CloseHandle(held);
    }
    CoTaskMemFree(folder);
  }
  LocalFree(s);
  return ok;
}

/* This person's SID as text, or NULL. */
static wchar_t *user_sid(void) {
  HANDLE t;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &t)) return NULL;
  BYTE buf[256];
  DWORD n = 0;
  wchar_t *s = NULL;
  if (GetTokenInformation(t, TokenUser, buf, sizeof buf, &n))
    ConvertSidToStringSidW(((TOKEN_USER *)buf)->User.Sid, &s);
  CloseHandle(t);
  return s;
}

/* Grants: made where missing (at install, and again if something took one away). 0 or the error. */
static DWORD grant_all(PSID sid, const wchar_t **rx, int nrx, const wchar_t **ro, int nro) {
  for (int k = 0; k < nrx + nro; k++) {
    const wchar_t *p = k < nrx ? rx[k] : ro[k - nrx];
    DWORD rights = k < nrx ? RIGHTS_RX : RIGHTS_RO;
    if (has_grant(sid, p, rights)) continue;
    DWORD e = set_grant(sid, p, rights, GRANT_ACCESS);
    if (e) {
      fwprintf(stderr, L"pompom-wall: granting %ls: %lu\n", p, e);
      return e;
    }
  }
  return 0;
}

/* A descriptor the parent did not pass is answered INVALID_HANDLE_VALUE, never a stop. */
static void no_stop(const wchar_t *e, const wchar_t *f, const wchar_t *file, unsigned l,
                    uintptr_t r) {
  (void)e, (void)f, (void)file, (void)l, (void)r;
}

static HANDLE job;
static JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits;

/* The Job's limits as now, with or without a user-time limit of `ms` for the picture starting.
 * Setting JOB_TIME starts the Job's counted time (ThisPeriodTotalUserTime) again. */
static BOOL set_budget(unsigned long long ms) {
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION li = limits;
  if (ms) {
    li.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_JOB_TIME;
    li.BasicLimitInformation.PerJobUserTimeLimit.QuadPart = (LONGLONG)ms * 10000;
  }
  return SetInformationJobObject(job, JobObjectExtendedLimitInformation, &li, sizeof li);
}

static void end_all(void) {
  TerminateJobObject(job, 126);
  ExitProcess(126);
}

/* Commands from Pompom, one a line on the fourth descriptor. Anything not its own ends the reader,
 * and so does the pipe closing: Pompom has gone, and a reader nobody is reading must not stay. */
static DWORD WINAPI control(void *arg) {
  HANDLE in = (HANDLE)arg;
  char line[64];
  size_t n = 0;
  for (;;) {
    char c;
    DWORD got = 0;
    if (!ReadFile(in, &c, 1, &got, NULL) || got == 0) end_all();
    if (c != '\n') {
      if (n + 1 >= sizeof line) end_all();
      line[n++] = c;
      continue;
    }
    line[n] = 0;
    n = 0;
    char *end = NULL;
    if (strncmp(line, "budget ", 7) != 0) end_all();
    unsigned long long ms = strtoull(line + 7, &end, 10);
    if (end == line + 7 || *end != ' ' || !set_budget(ms)) end_all();
    unsigned long long id = strtoull(end + 1, &end, 10);
    if (*end) end_all();
    char ack[40];
    int len = snprintf(ack, sizeof ack, "ok %llu\n", id);
    DWORD wrote = 0;
    if (len < 0 || !WriteFile(in, ack, (DWORD)len, &wrote, NULL) || wrote != (DWORD)len) end_all();
  }
  return 0; /* never reached */
}

/* One argument quoted as the C runtime reads it back (backslashes before a quote doubled). */
static BOOL quote(wchar_t *cmd, size_t size, const wchar_t *arg) {
  size_t at = wcslen(cmd);
  if (at + 1 >= size) return FALSE;
  if (at) cmd[at++] = L' ';
  cmd[at++] = L'"';
  for (const wchar_t *p = arg;; p++) {
    size_t slashes = 0;
    while (*p == L'\\') p++, slashes++;
    size_t need = !*p ? slashes * 2 : *p == L'"' ? slashes * 2 + 1 : slashes;
    if (at + need + 3 >= size) return FALSE;
    for (size_t k = 0; k < need; k++) cmd[at++] = L'\\';
    if (!*p) break;
    cmd[at++] = *p;
  }
  cmd[at++] = L'"';
  cmd[at] = 0;
  return TRUE;
}

int wmain(int argc, wchar_t **argv) {
  enum { RUN, GRANT, REMOVE, REVOKE } mode = RUN;
  DWORD memMb = 1024;
  const wchar_t *rx[MOST_PATHS], *ro[MOST_PATHS];
  int nrx = 0, nro = 0, i = 1;
  for (; i < argc; i++) {
    if (!wcscmp(argv[i], L"--")) {
      i++;
      break;
    } else if (!wcscmp(argv[i], L"--grant") && i == 1) {
      mode = GRANT;
    } else if (!wcscmp(argv[i], L"--remove") && i == 1) {
      mode = REMOVE;
    } else if (!wcscmp(argv[i], L"--revoke") && i == 1) {
      mode = REVOKE;
    } else if (!wcscmp(argv[i], L"--mem") && i + 1 < argc) {
      memMb = (DWORD)wcstoul(argv[++i], NULL, 10);
    } else if (!wcscmp(argv[i], L"--rx") && i + 1 < argc && nrx < MOST_PATHS) {
      rx[nrx++] = argv[++i];
    } else if (!wcscmp(argv[i], L"--ro") && i + 1 < argc && nro < MOST_PATHS) {
      ro[nro++] = argv[++i];
    } else {
      fwprintf(stderr, L"pompom-wall: bad argument %ls\n", argv[i]);
      return 2;
    }
  }
  for (int k = 0; k < nrx + nro; k++) {
    const wchar_t *p = k < nrx ? rx[k] : ro[k - nrx];
    /* Absolute paths with a drive only (C:\...): never a share, a device or a relative path. */
    if (!(iswalpha(p[0]) && p[1] == L':' && p[2] == L'\\')) {
      fwprintf(stderr, L"pompom-wall: %ls is not an absolute path\n", p);
      return 2;
    }
  }
  if (mode == RUN && (i >= argc || memMb < 64)) {
    fprintf(stderr, "pompom-wall: usage: [--mem MB] [--rx PATH]... [--ro PATH]... -- PROGRAM\n");
    return 2;
  }

  if (mode == REVOKE) {
    BOOL ok = TRUE;
    for (int s = 0; s < SLOTS; s++) {
      wchar_t name[32];
      slot_name(name, s);
      PSID sid = NULL;
      if (!SUCCEEDED(DeriveAppContainerSidFromAppContainerName(name, &sid))) {
        ok = FALSE;
        continue;
      }
      for (int k = 0; k < nrx; k++)
        if (set_grant(sid, rx[k], RIGHTS_RX, REVOKE_ACCESS) != ERROR_SUCCESS) ok = FALSE;
      for (int k = 0; k < nro; k++)
        if (set_grant(sid, ro[k], RIGHTS_RO, REVOKE_ACCESS) != ERROR_SUCCESS) ok = FALSE;
      FreeSid(sid);
    }
    return ok ? 0 : 126;
  }

  if (mode == REMOVE) {
    BOOL ok = TRUE;
    for (int s = 0; s < SLOTS; s++) {
      wchar_t name[32];
      slot_name(name, s);
      PSID sid = NULL;
      if (SUCCEEDED(DeriveAppContainerSidFromAppContainerName(name, &sid))) {
        for (int k = 0; k < nrx; k++) set_grant(sid, rx[k], RIGHTS_RX, REVOKE_ACCESS);
        for (int k = 0; k < nro; k++) set_grant(sid, ro[k], RIGHTS_RO, REVOKE_ACCESS);
        FreeSid(sid);
      }
      HRESULT hr = DeleteAppContainerProfile(name);
      if (!SUCCEEDED(hr) && hr != HRESULT_FROM_WIN32(ERROR_NOT_FOUND)) ok = FALSE;
    }
    return ok ? 0 : 126;
  }

  if (mode == GRANT) {
    for (int s = 0; s < SLOTS; s++) {
      wchar_t name[32];
      slot_name(name, s);
      PSID sid = container(name);
      if (!sid) {
        fprintf(stderr, "pompom-wall: no AppContainer can be made here\n");
        return 125;
      }
      if (grant_all(sid, rx, nrx, ro, nro)) return 126;
      FreeSid(sid);
    }
    return 0;
  }

  /* The control pipe, Node's stdio[3], read by the C runtime from what the parent passed. */
  _set_invalid_parameter_handler(no_stop);
  HANDLE ctl = (HANDLE)_get_osfhandle(3);
  if (ctl == INVALID_HANDLE_VALUE) {
    fprintf(stderr, "pompom-wall: no control pipe\n");
    return 2;
  }
  SetHandleInformation(ctl, HANDLE_FLAG_INHERIT, 0);

  /* An AppContainer no other run is using, and whose folder is empty. The lock is this person's
   * across all their sessions, as a profile is (Codex recheck). */
  wchar_t *me = user_sid();
  if (!me) fail("the user's SID", GetLastError());
  PSID sid = NULL;
  for (int s = 0; s < SLOTS && !sid; s++) {
    wchar_t name[32], lock[256];
    slot_name(name, s);
    _snwprintf(lock, 255, L"Global\\Pompom.Reader.%ls.Slot.%d", me, s);
    lock[255] = 0;
    HANDLE m = CreateMutexW(NULL, FALSE, lock);
    if (!m) continue;
    DWORD w = WaitForSingleObject(m, 0);
    if (w != WAIT_OBJECT_0 && w != WAIT_ABANDONED) {
      CloseHandle(m);
      continue;
    }
    PSID candidate = container(name);
    if (!candidate) {
      fprintf(stderr, "pompom-wall: no AppContainer can be made here\n");
      return 125;
    }
    if (grant_all(candidate, rx, nrx, ro, nro)) return 126;
    /* Emptied by handles first, then the profile made again: what a reader could leave on the folder
     * itself (a named stream) or in the profile's own registry goes with it. */
    if (empty_own_folder(candidate) && SUCCEEDED(DeleteAppContainerProfile(name))) {
      FreeSid(candidate);
      candidate = container(name);
      if (!candidate) {
        fprintf(stderr, "pompom-wall: no AppContainer can be made here\n");
        return 125;
      }
      sid = candidate; /* its mutex stays held until this helper ends */
    } else {
      FreeSid(candidate);
      ReleaseMutex(m);
      CloseHandle(m);
    }
  }
  if (!sid) {
    fprintf(stderr, "pompom-wall: no free AppContainer\n");
    return 122;
  }

  /* A desktop of its own, made for this run and closed after it, so the reader never shares the
   * user's desktop (where it could read the keyboard's state or the screen; Claude review). The
   * window station's grant lets Node's libraries start on it (0xC0000142 without). */
  grant_object(sid, GetProcessWindowStation(),
               WINSTA_ACCESSGLOBALATOMS | WINSTA_READATTRIBUTES | READ_CONTROL | SYNCHRONIZE);
  wchar_t deskName[64], deskPath[128], winsta[64] = L"";
  _snwprintf(deskName, 63, L"Pompom.Reader.%lu", GetCurrentProcessId());
  deskName[63] = 0;
  HDESK desk = CreateDesktopW(deskName, NULL, NULL, 0,
                              DESKTOP_READOBJECTS | DESKTOP_WRITEOBJECTS | DESKTOP_CREATEWINDOW |
                                  READ_CONTROL | WRITE_DAC,
                              NULL);
  if (!desk) fail("its own desktop", GetLastError());
  grant_object(sid, (HANDLE)desk, DESKTOP_READOBJECTS | DESKTOP_WRITEOBJECTS | DESKTOP_CREATEWINDOW | READ_CONTROL);
  GetUserObjectInformationW(GetProcessWindowStation(), UOI_NAME, winsta, sizeof winsta, NULL);
  _snwprintf(deskPath, 127, L"%ls\\%ls", winsta, deskName);
  deskPath[127] = 0;

  static wchar_t cmd[32768];
  cmd[0] = 0;
  for (int k = i; k < argc; k++)
    if (!quote(cmd, sizeof cmd / sizeof cmd[0], argv[k])) fail("command line", ERROR_BUFFER_OVERFLOW);

  /* A few names only, nothing else of the user's environment: Windows' folder and drive (Winsock
   * and Node need them); the temporary and local folders, which Windows itself points at the
   * AppContainer's own folder when it starts one (CreateProcess refuses, 203, without them); and
   * the mark the reader requires before it reads anything. */
  static wchar_t env[8 * (MAX_PATH + 32)];
  {
    static const wchar_t *names[] = {L"SystemRoot", L"SystemDrive", L"LOCALAPPDATA", L"TEMP",
                                      L"TMP", L"USERPROFILE"};
    size_t at = 0, room = sizeof env / sizeof env[0];
    for (size_t k = 0; k < sizeof names / sizeof names[0]; k++) {
      wchar_t value[MAX_PATH];
      DWORD n = GetEnvironmentVariableW(names[k], value, MAX_PATH);
      if (n == 0 || n >= MAX_PATH) continue;
      int w = _snwprintf(env + at, room - at - 2, L"%ls=%ls", names[k], value);
      if (w < 0) fail("environment", ERROR_BUFFER_OVERFLOW);
      at += (size_t)w + 1;
      env[at - 1] = 0;
    }
    const wchar_t *mark = L"POMPOM_WALL_FINAL=1";
    size_t m = wcslen(mark);
    if (at + m + 2 > room) fail("environment", ERROR_BUFFER_OVERFLOW);
    wmemcpy(env + at, mark, m + 1);
    at += m + 1;
    env[at] = 0; /* the block's end */
  }

  job = CreateJobObjectW(NULL, NULL);
  if (!job) fail("CreateJobObject", GetLastError());
  limits.BasicLimitInformation.LimitFlags =
      JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS |
      JOB_OBJECT_LIMIT_PROCESS_MEMORY | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
  limits.BasicLimitInformation.ActiveProcessLimit = 1;
  limits.ProcessMemoryLimit = (SIZE_T)memMb * 1024 * 1024;
  if (!set_budget(0)) fail("job limits", GetLastError());
  JOBOBJECT_BASIC_UI_RESTRICTIONS ui = {
      JOB_OBJECT_UILIMIT_DESKTOP | JOB_OBJECT_UILIMIT_DISPLAYSETTINGS |
      JOB_OBJECT_UILIMIT_EXITWINDOWS | JOB_OBJECT_UILIMIT_GLOBALATOMS | JOB_OBJECT_UILIMIT_HANDLES |
      JOB_OBJECT_UILIMIT_READCLIPBOARD | JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS |
      JOB_OBJECT_UILIMIT_WRITECLIPBOARD};
  if (!SetInformationJobObject(job, JobObjectBasicUIRestrictions, &ui, sizeof ui))
    fail("job ui", GetLastError());

  /* LPAC, with registryRead alone. */
  SECURITY_CAPABILITIES caps = {0};
  caps.AppContainerSid = sid;
  SID_AND_ATTRIBUTES cap = {0};
  {
    typedef BOOL(WINAPI * Derive)(LPCWSTR, PSID **, DWORD *, PSID **, DWORD *);
    Derive derive = (Derive)(void *)GetProcAddress(GetModuleHandleW(L"kernelbase.dll"),
                                                   "DeriveCapabilitySidsFromName");
    PSID *gs = NULL, *cs = NULL;
    DWORD ng = 0, nc = 0;
    if (!derive || !derive(L"registryRead", &gs, &ng, &cs, &nc) || nc < 1)
      fail("capability", GetLastError());
    cap.Sid = cs[0];
    cap.Attributes = SE_GROUP_ENABLED;
    caps.Capabilities = &cap;
    caps.CapabilityCount = 1;
  }
  DWORD lpac = PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT;
  DWORD child = PROCESS_CREATION_CHILD_PROCESS_RESTRICTED;

  /* Only the standard handles inherited, each once. */
  HANDLE std3[3] = {GetStdHandle(STD_INPUT_HANDLE), GetStdHandle(STD_OUTPUT_HANDLE),
                    GetStdHandle(STD_ERROR_HANDLE)};
  HANDLE inh[3];
  int ninh = 0;
  for (int k = 0; k < 3; k++) {
    if (!std3[k] || std3[k] == INVALID_HANDLE_VALUE) continue;
    int seen = 0;
    for (int j = 0; j < ninh; j++) seen |= inh[j] == std3[k];
    if (seen) continue;
    if (!SetHandleInformation(std3[k], HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) continue;
    inh[ninh++] = std3[k];
  }
  SIZE_T sz = 0;
  InitializeProcThreadAttributeList(NULL, 4, 0, &sz);
  LPPROC_THREAD_ATTRIBUTE_LIST al = HeapAlloc(GetProcessHeap(), 0, sz);
  if (!al || !InitializeProcThreadAttributeList(al, 4, 0, &sz)) fail("attributes", GetLastError());
  if (!UpdateProcThreadAttribute(al, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &caps,
                                 sizeof caps, NULL, NULL))
    fail("AppContainer", GetLastError());
  if (!UpdateProcThreadAttribute(al, 0, PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY,
                                 &lpac, sizeof lpac, NULL, NULL))
    fail("LPAC", GetLastError());
  if (!UpdateProcThreadAttribute(al, 0, PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY, &child,
                                 sizeof child, NULL, NULL))
    fail("child process policy", GetLastError());
  if (ninh && !UpdateProcThreadAttribute(al, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inh,
                                         ninh * sizeof(HANDLE), NULL, NULL))
    fail("handle list", GetLastError());

  STARTUPINFOEXW si = {0};
  si.StartupInfo.cb = sizeof si;
  si.lpAttributeList = al;
  si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  si.StartupInfo.lpDesktop = deskPath;
  si.StartupInfo.hStdInput = std3[0];
  si.StartupInfo.hStdOutput = std3[1];
  si.StartupInfo.hStdError = std3[2];
  PROCESS_INFORMATION pi;
  /* Started suspended, put in the Job, then let run: it never runs a moment outside it. */
  if (!CreateProcessW(NULL, cmd, NULL, NULL, ninh ? TRUE : FALSE,
                      EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT,
                      env, NULL, &si.StartupInfo, &pi))
    fail("CreateProcess", GetLastError());
  if (!AssignProcessToJobObject(job, pi.hProcess)) {
    TerminateProcess(pi.hProcess, 126);
    fail("putting the reader in its Job", GetLastError());
  }
  HANDLE t = CreateThread(NULL, 0, control, ctl, 0, NULL);
  if (!t) {
    TerminateProcess(pi.hProcess, 126);
    fail("control", GetLastError());
  }
  CloseHandle(t);
  ResumeThread(pi.hThread);
  CloseHandle(pi.hThread);
  WaitForSingleObject(pi.hProcess, INFINITE);
  DWORD code = 126;
  GetExitCodeProcess(pi.hProcess, &code);
  CloseHandle(pi.hProcess);
  CloseDesktop(desk);
  empty_own_folder(sid); /* and if this fails, the next start finds it not empty and moves on */
  /* Ended by the Job: said by codes of its own, so Pompom knows a picture past its budget or its
   * memory from a crash, and does not try it again. */
  if (code == 0xC0000044) return 120; /* STATUS_QUOTA_EXCEEDED: past the processor-time budget */
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION used;
  if (QueryInformationJobObject(job, JobObjectExtendedLimitInformation, &used, sizeof used, NULL) &&
      used.PeakProcessMemoryUsed + 16 * 1024 * 1024 >= limits.ProcessMemoryLimit)
    return 121; /* reached its memory cap */
  return (int)code;
}
