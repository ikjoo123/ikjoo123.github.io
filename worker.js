const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Expose-Headers": "Content-Disposition, X-Download-Filename",
  "Access-Control-Max-Age": "86400"
};

const MAX_STORAGE = 9 * 1024 * 1024 * 1024;
const NOTES_PREFIX = "__notes__/";
const EVENTS_PREFIX = "__calendar__/";
const DREAMS_PREFIX = "__dreams__/";

function jsonResponse(data, status) {
  if (status === undefined) {
    status = 200;
  }

  return new Response(JSON.stringify(data), {
    status: status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders
    }
  });
}

function errorResponse(message, status) {
  if (status === undefined) {
    status = 400;
  }

  return jsonResponse(
    {
      error: message
    },
    status
  );
}

function base64urlEncode(data) {
  let result = btoa(data);

  result = result.replace(/\+/g, "-");
  result = result.replace(/\//g, "_");
  result = result.replace(/=+$/, "");

  return result;
}

function base64urlDecode(data) {
  let value = data;

  value = value.replace(/-/g, "+");
  value = value.replace(/_/g, "/");

  while (value.length % 4 !== 0) {
    value += "=";
  }

  return atob(value);
}

async function makeSignature(payload, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    {
      name: "HMAC",
      hash: "SHA-256"
    },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload)
  );

  const bytes = new Uint8Array(signature);
  let binary = "";

  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }

  return base64urlEncode(binary);
}

async function createToken(username, password) {
  const payloadObject = {
    user: username,
    exp: Math.floor(Date.now() / 1000) + 604800
  };

  const payload = base64urlEncode(
    JSON.stringify(payloadObject)
  );

  const signature = await makeSignature(
    payload,
    password
  );

  return payload + "." + signature;
}


async function hashBoardPassword(password) {
  const iterations = 10000;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({name:"PBKDF2", salt, iterations, hash:"SHA-256"}, key, 256);
  const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,"0")).join("");
  return "pbkdf2$" + iterations + "$" + hex(salt) + "$" + hex(bits);
}
async function verifyBoardPassword(password, stored) {
  try {
    const parts = String(stored || "").split("$");
    if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
    const iterations = Number(parts[1]);
    if (!Number.isInteger(iterations) || iterations < 10000 || iterations > 500000) return false;
    const fromHex = value => {
      if (!/^(?:[a-f0-9]{2})+$/i.test(value)) throw new Error("invalid hex");
      return new Uint8Array(value.match(/.{2}/g).map(x => parseInt(x,16)));
    };
    const salt = fromHex(parts[2]), expected = fromHex(parts[3]);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    const actual = new Uint8Array(await crypto.subtle.deriveBits({name:"PBKDF2", salt, iterations, hash:"SHA-256"}, key, 256));
    if (actual.length !== expected.length) return false;
    let diff = 0;
    for (let i=0;i<actual.length;i++) diff |= actual[i] ^ expected[i];
    return diff === 0;
  } catch (_) { return false; }
}

async function getAuthRole(request, env) {
  try {
    const authorization = request.headers.get("Authorization") || "";
    if (!authorization.startsWith("Bearer ")) return null;
    const token = authorization.substring(7).trim();
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const payload = parts[0];
    const signature = parts[1];
    const expected = await makeSignature(payload, env.AUTH_PASSWORD);
    if (signature !== expected) return null;
    const data = JSON.parse(base64urlDecode(payload));
    if (!data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
    if (data.user === env.AUTH_USER) return "admin";
    if (data.role === "guest") return "guest";
    return null;
  } catch (error) {
    return null;
  }
}

async function verifyToken(request, env) {
  try {
    const authorization =
      request.headers.get("Authorization") || "";

    if (!authorization.startsWith("Bearer ")) {
      return false;
    }

    const token =
      authorization.substring(7).trim();

    const parts = token.split(".");

    if (parts.length !== 2) {
      return false;
    }

    const payload = parts[0];
    const signature = parts[1];

    const expected =
      await makeSignature(
        payload,
        env.AUTH_PASSWORD
      );

    if (signature !== expected) {
      return false;
    }

    const data =
      JSON.parse(
        base64urlDecode(payload)
      );

    if (!data.exp) {
      return false;
    }

    if (
      data.exp <
      Math.floor(Date.now() / 1000)
    ) {
      return false;
    }

    return data.user === env.AUTH_USER;
  } catch (error) {
    return false;
  }
}

function cleanFolder(folder) {
  let value = String(folder || "");

  value = value.replace(/^\/+/g, "");
  value = value.replace(/\/+$/g, "");

  return value;
}

function getOriginalName(object) {
  const metadata = object && object.customMetadata;

  if (metadata && metadata.originalName) {
    return String(metadata.originalName);
  }

  const key = String((object && object.key) || "");
  const parts = key.split("/").filter(Boolean);
  let name = parts.length ? parts[parts.length - 1] : "";

  // 예전 업로드 방식의 타임스탬프 접두사를 제거합니다.
  name = name.replace(/^\d+-/, "");

  try {
    name = decodeURIComponent(name);
  } catch (error) {
    // 이미 일반 문자열이면 그대로 사용합니다.
  }

  return name || "이름 없는 파일";
}

async function getStorageUsage(env) {
  let cursor = undefined;
  let total = 0;

  do {
    const options = {
      limit: 1000
    };

    if (cursor) {
      options.cursor = cursor;
    }

    const result =
      await env.FILES.list(options);

    for (
      let i = 0;
      i < result.objects.length;
      i++
    ) {
      const object =
        result.objects[i];

      if (
        !object.key.startsWith(
          NOTES_PREFIX
        )
      ) {
        total += object.size || 0;
      }
    }

    cursor =
      result.truncated
        ? result.cursor
        : undefined;

  } while (cursor);

  return total;
}

function validNoteId(id) {
  return (
    id &&
    !id.includes("/") &&
    !id.includes("\\") &&
    !id.includes("..")
  );
}

function cleanText(value, maxLength) {
  return String(value || "")
    .trim()
    .slice(0, maxLength);
}

export default {
  async fetch(request, env) {

    /*
     * CORS preflight
     * 반드시 가장 먼저 처리
     */
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: corsHeaders
      });
    }

    try {
      const url =
        new URL(request.url);

      /*
       * LOGIN
       */
      if (
        url.pathname === "/api/login" &&
        request.method === "POST"
      ) {
        let body;

        try {
          body = await request.json();
        } catch (error) {
          return errorResponse(
            "잘못된 로그인 요청입니다.",
            400
          );
        }

        if (
          body.username !==
            env.AUTH_USER ||
          body.password !==
            env.AUTH_PASSWORD
        ) {
          return errorResponse(
            "아이디 또는 비밀번호가 틀렸습니다.",
            401
          );
        }

        const token =
          await createToken(
            env.AUTH_USER,
            env.AUTH_PASSWORD
          );

        return jsonResponse({
          ok: true,
          token: token,
          username: env.AUTH_USER,
          role: "admin"
        });
      }

      /*
       * GUEST LOGIN
       */
      if (
        url.pathname === "/api/guest" &&
        request.method === "POST"
      ) {
        const token = await createToken("guest", env.AUTH_PASSWORD);
        const payloadParts = token.split(".");
        const guestPayload = JSON.parse(base64urlDecode(payloadParts[0]));
        guestPayload.role = "guest";
        const payload = base64urlEncode(JSON.stringify(guestPayload));
        const signature = await makeSignature(payload, env.AUTH_PASSWORD);
        return jsonResponse({
          ok: true,
          token: payload + "." + signature,
          username: "guest",
          role: "guest"
        });
      }

      /*
       * ME
       */
      if (
        url.pathname === "/api/me" &&
        request.method === "GET"
      ) {
        const role = await getAuthRole(request, env);
        if (!role) {
          return errorResponse(
            "로그인이 필요합니다.",
            401
          );
        }

        return jsonResponse({
          authenticated: true,
          user: role === "admin" ? env.AUTH_USER : "guest",
          role: role
        });
      }

      /*
       * LOGOUT
       */
      if (
        url.pathname === "/api/logout" &&
        request.method === "POST"
      ) {
        return jsonResponse({
          ok: true
        });
      }

      /*
       * DUTY DATA STORAGE
       * 간호사 / 보조원 / 의사 / PA / 응급구조사를 서로 독립 저장합니다.
       * 기존 단일 duty JSON도 하위호환으로 읽습니다.
       */
      const dutySectionMatch = url.pathname.match(/^\/api\/duty\/(\d{4}-\d{2})(?:\/(nurses|assistants|doctors|pa|emt))?$/);
      async function readLegacyDuty(month) {
        const object = await env.FILES.get("duty/" + month + ".json");
        if (!object) return {staff: [], doctorData: {}};
        try { return JSON.parse(await object.text()); } catch (_) { return {staff: [], doctorData: {}}; }
      }
      async function readDutySection(month, section) {
        const object = await env.FILES.get("duty-sections/" + month + "/" + section + ".json");
        if (!object) return null;
        try { return JSON.parse(await object.text()); } catch (_) { return null; }
      }
      async function readDutyUpdatedAt(month) {
        const object = await env.FILES.get("duty-sections/" + month + "/_updated-at.json");
        if (!object) return {};
        try {
          const value = JSON.parse(await object.text());
          return value && typeof value === "object" && !Array.isArray(value) ? value : {};
        } catch (_) { return {}; }
      }
      async function backupDuty(month) {
        const object = await env.FILES.get("duty/" + month + ".json");
        if (!object) return;
        const text = await object.text();
        await env.FILES.put("duty-backups/" + month + "/legacy-" + new Date().toISOString().replace(/[:.]/g,"-") + ".json", text, {httpMetadata:{contentType:"application/json; charset=utf-8"}});
      }
      async function backupDutySection(month, section) {
        const key = "duty-sections/" + month + "/" + section + ".json";
        const object = await env.FILES.get(key);
        if (!object) return;
        const text = await object.text();
        await env.FILES.put("duty-backups/" + month + "/" + section + "-" + new Date().toISOString().replace(/[:.]/g,"-") + ".json", text, {httpMetadata:{contentType:"application/json; charset=utf-8"}});
      }
      async function getCombinedDuty(month) {
        const sectionNames = ["nurses","assistants","doctors","pa","emt"];
        const [legacy, updatedAt, sectionObjects, legacyObject] = await Promise.all([
          readLegacyDuty(month),
          readDutyUpdatedAt(month),
          Promise.all(sectionNames.map(sectionName => env.FILES.get("duty-sections/" + month + "/" + sectionName + ".json"))),
          env.FILES.head("duty/" + month + ".json")
        ]);
        const sectionValues = await Promise.all(sectionObjects.map(async object => {
          if (!object) return null;
          try { return JSON.parse(await object.text()); } catch (_) { return null; }
        }));
        for (let i = 0; i < sectionNames.length; i++) {
          const sectionName = sectionNames[i];
          if (!updatedAt[sectionName] && sectionObjects[i]?.uploaded) {
            updatedAt[sectionName] = sectionObjects[i].uploaded.toISOString();
          }
        }
        // Older monthly duty files store doctors in one combined object rather than
        // a separate doctors section. Use that object's actual R2 upload time.
        if (!updatedAt.doctors && legacyObject?.uploaded &&
            legacy.doctorData && Object.keys(legacy.doctorData).length) {
          updatedAt.doctors = legacyObject.uploaded.toISOString();
        }
        const data = {staff:Array.isArray(legacy.staff)?legacy.staff:[], doctorData:legacy.doctorData&&typeof legacy.doctorData==="object"?legacy.doctorData:{}, updatedAt};
        const [nurses, assistants, doctors, pa, emt] = sectionValues;
        if (Array.isArray(nurses)) data.staff = data.staff.filter(s=>s[0]!=="n").concat(nurses);
        if (Array.isArray(assistants)) data.staff = data.staff.filter(s=>s[0]!=="a").concat(assistants);
        if (doctors && typeof doctors==="object") data.doctorData = {...data.doctorData,...doctors};
        if (Array.isArray(pa)) data.doctorData.pa = pa;
        if (Array.isArray(emt)) data.doctorData.emt = emt;
        return data;
      }

      /*
       * MONTHLY PUBLIC DUTY BOARD
       * 댓글/첨부파일은 월별로 R2에 분리 저장됩니다.
       */
      const boardGet = url.pathname.match(/^\/api\/duty-board\/(\d{4}-\d{2})$/);
      const boardUpload = url.pathname.match(/^\/api\/duty-board\/(\d{4}-\d{2})\/posts$/);
      const boardFile = url.pathname.match(/^\/api\/duty-board-file\/(\d{4}-\d{2})\/([^/]+)$/);
      const validBoardMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);

      if (boardGet && request.method === "GET") {
        const month = boardGet[1];
        if (!validBoardMonth(month)) return errorResponse("월 형식이 올바르지 않습니다.", 400);
        const obj = await env.FILES.get("duty-board/" + month + "/posts.json");
        let posts = [];
        if (obj) { try { posts = JSON.parse(await obj.text()); if (!Array.isArray(posts)) posts = []; } catch (_) { posts = []; } }
        const publicPosts = posts.map(post => {
          const {editPasswordHash, ...visible} = post || {};
          return {...visible, hasEditPassword: Boolean(editPasswordHash)};
        });
        return new Response(JSON.stringify({month, posts:publicPosts}), {status:200,headers:{...corsHeaders,"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
      }

      if (boardUpload && request.method === "POST") {
        const month = boardUpload[1];
        if (!validBoardMonth(month)) return errorResponse("월 형식이 올바르지 않습니다.", 400);
        let form;
        try { form = await request.formData(); } catch (_) { return errorResponse("업로드 형식이 올바르지 않습니다.", 400); }
        const author = cleanText(form.get("author"), 40) || "익명";
        const message = String(form.get("message") || "").trim().slice(0, 5000);
        const editPassword = String(form.get("editPassword") || "").trim();
        const file = form.get("file");
        if (editPassword && editPassword.length < 4) return errorResponse("비밀번호는 4자 이상 입력해주세요.", 400);
        if (editPassword.length > 128) return errorResponse("비밀번호는 128자 이하로 입력해주세요.", 400);
        if (!message && !(file instanceof File)) return errorResponse("글이나 파일을 입력해주세요.", 400);
        
        const id = crypto.randomUUID().replace(/-/g, "");
        let attachment = null;
        if (file instanceof File && file.size > 0) {
          let original = cleanText(file.name, 180).replace(/[\\/\\\\]/g, "_") || "첨부파일";
          const prefix = "duty-board/" + month + "/files/";
          let key = prefix + original;
          if (await env.FILES.head(key)) {
            const dot = original.lastIndexOf(".");
            const stem = dot > 0 ? original.slice(0, dot) : original;
            const ext = dot > 0 ? original.slice(dot) : "";
            let n = 2;
            do { original = stem + " (" + n++ + ")" + ext; key = prefix + original; } while (await env.FILES.head(key) && n < 10000);
          }
          await env.FILES.put(key, file.stream(), {httpMetadata:{contentType:file.type || "application/octet-stream",contentDisposition:"attachment"}});
          attachment = {name: original, size:file.size, key:key};
        }
        const postsKey = "duty-board/" + month + "/posts.json";
        const oldObj = await env.FILES.get(postsKey);
        let posts = [];
        if (oldObj) { try { posts = JSON.parse(await oldObj.text()); if (!Array.isArray(posts)) posts = []; } catch (_) { posts = []; } }
        const editPasswordHash = editPassword ? await hashBoardPassword(editPassword) : null;
        const post = {id, author, message, createdAt:new Date().toISOString(), attachment, ...(editPasswordHash ? {editPasswordHash} : {})};
        posts.unshift(post);
        await env.FILES.put(postsKey, JSON.stringify(posts), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
        return jsonResponse({ok:true, post}, 201);
      }

      const boardPostMatch = url.pathname.match(/^\/api\/duty-board\/(\d{4}-\d{2})\/posts\/([^/]+)$/);
      if (boardPostMatch && (request.method === "PUT" || request.method === "DELETE")) {
        const isAdmin = await verifyToken(request, env);
        let requestBody = {};
        try { requestBody = await request.json(); } catch (_) { requestBody = {}; }
        const month = boardPostMatch[1];
        const postId = boardPostMatch[2];
        if (!validBoardMonth(month) || !/^[a-f0-9]{32}$/i.test(postId)) return errorResponse("게시글 주소가 올바르지 않습니다.", 400);
        const postsKey = "duty-board/" + month + "/posts.json";
        const oldObj = await env.FILES.get(postsKey);
        if (!oldObj) return errorResponse("게시글을 찾을 수 없습니다.", 404);
        let postsText = "[]";
        let posts;
        try {
          postsText = await oldObj.text();
          posts = JSON.parse(postsText);
        } catch (_) {
          postsText = "[]";
          posts = [];
        }
        if (!Array.isArray(posts)) { posts = []; postsText = "[]"; }
        const index = posts.findIndex(p => p && p.id === postId);
        if (index < 0) return errorResponse("게시글을 찾을 수 없습니다.", 404);
        const current = posts[index];
        if (!isAdmin && current.editPasswordHash && !(await verifyBoardPassword(String(requestBody.password || ""), current.editPasswordHash))) {
          return errorResponse("게시글 비밀번호가 올바르지 않습니다.", 403);
        }
        if (request.method === "PUT") {
          const body = requestBody;
          const author = cleanText(body.author, 40) || "익명";
          const message = String(body.message || "").trim().slice(0, 5000);
          if (!message && !current.attachment) return errorResponse("글 내용 또는 첨부파일이 있어야 합니다.", 400);
          posts[index] = {...current, author, message, updatedAt:new Date().toISOString()};
          await env.FILES.put(postsKey, JSON.stringify(posts), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
          return jsonResponse({ok:true, post:posts[index]});
        }
        posts.splice(index, 1);
        await env.FILES.put(postsKey, JSON.stringify(posts), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
        if (current.attachment && typeof current.attachment.key === "string" && current.attachment.key.startsWith("duty-board/" + month + "/files/")) {
          await env.FILES.delete(current.attachment.key);
        }
        return jsonResponse({ok:true, deleted:postId});
      }

      if (boardFile && request.method === "GET") {
        const month = boardFile[1], id = boardFile[2];
        if (!validBoardMonth(month)) return errorResponse("월 형식이 올바르지 않습니다.", 400);
        let fileName; try { fileName = decodeURIComponent(id); } catch (_) { return errorResponse("첨부파일 주소가 올바르지 않습니다.", 400); } if (!fileName || fileName.includes("/") || fileName.includes("\\")) return errorResponse("첨부파일 주소가 올바르지 않습니다.", 400); const obj = await env.FILES.get("duty-board/" + month + "/files/" + fileName);
        if (!obj) return errorResponse("첨부파일을 찾을 수 없습니다.", 404);
        const headers = new Headers(corsHeaders);
        obj.writeHttpMetadata(headers);
        headers.set("Cache-Control", "public, max-age=3600");
        headers.set("Content-Disposition", "attachment");
        return new Response(obj.body, {status:200,headers});
      }

      /*
       * PUBLIC DUTY DATA
       * 근무표는 로그인 없이 조회할 수 있습니다.
       */
      const dutySectionGetMatch = url.pathname.match(/^\/api\/duty\/(\d{4}-\d{2})\/(nurses|assistants|doctors|pa|emt)$/);
      if (dutySectionGetMatch && request.method === "GET") {
        const month = dutySectionGetMatch[1];
        const section = dutySectionGetMatch[2];
        if (month === "2026-10" && section === "nurses") {
          try {
            const markerKey = "duty-sections/2026-10/.song-song-ji-patched";
            if (!(await env.FILES.get(markerKey))) {
              const current = await readDutySection(month, section);
              const shifts = ["D","D","X","X","X","D","D","D","N","N","X","X","X","D1","D","D","X","D","E","N","N","X","X","E2","E","E","E","X","X","E","E"];
              if (Array.isArray(current)) {
                const idx = current.findIndex(s => Array.isArray(s) && s[0] === "n" && s[1] === "송송지");
                if (idx >= 0) {
                  const value = current.map((s,i) => i === idx ? [s[0], s[1], shifts] : s);
                  if (JSON.stringify(current) !== JSON.stringify(value)) {
                    await backupDuty(month); await backupDutySection(month, section);
                    await env.FILES.put("duty-sections/2026-10/nurses.json", JSON.stringify(value), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
                    const updatedAt = await readDutyUpdatedAt(month); updatedAt.nurses = new Date().toISOString();
                    await env.FILES.put("duty-sections/2026-10/_updated-at.json", JSON.stringify(updatedAt), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
                  }
                  await env.FILES.put(markerKey, JSON.stringify({ok:true,appliedAt:new Date().toISOString()}), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
                }
              }
            }
          } catch (_) {}
        }
        if (month === "2026-10" && section === "emt") {
          try {
            const current = await readDutySection(month, section);
            if (!Array.isArray(current) || current.length === 0) {
              const value = [["오혜영","김로이","최희주"],["오혜영","이단비","김로이"],["최지수","오혜영","이단비"],["최지수","최희주","이단비"],["김로이","최지수","최희주"],["김로이","오혜영","최희주"],["이단비","김로이","오혜영"],["최지수","김로이","오혜영"],["이단비","최지수","김로이"],["최희주","최지수","김로이"],["최희주","이단비","최지수"],["최희주","이단비","최지수"],["오혜영","최희주","이단비"],["오혜영","최희주","이단비"],["김로이","오혜영","최지수"],["김로이","오혜영","최지수"],["최희주","김로이","오혜영"],["이단비","최희주","오혜영"],["이단비","최지수","최희주"],["김로이","최지수","이단비"],["김로이","오혜영","이단비"],["최희주","김로이","오혜영"],["최지수","최희주","이단비"],["최지수","최희주","김로이"],["최지수","오혜영","김로이"],["이단비","최지수","김로이"],["최희주","이단비","최지수"],["최희주","이단비","오혜영"],["김로이","이단비","최희주"],["최지수","이단비","최희주"],["오혜영","김로이","최지수"]];
              await env.FILES.put("duty-sections/2026-10/emt.json", JSON.stringify(value), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
              const updatedAt = await readDutyUpdatedAt(month); updatedAt.emt = new Date().toISOString();
              await env.FILES.put("duty-sections/2026-10/_updated-at.json", JSON.stringify(updatedAt), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
            }
          } catch (_) {}
        }
        const value = await readDutySection(month, section);
        if (value === null) return errorResponse("근무 데이터를 찾을 수 없습니다.", 404);
        return new Response(JSON.stringify(value), {status:200,headers:{...corsHeaders,"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
      }

      const dutyMatch = url.pathname.match(/^\/api\/duty\/(\d{4}-\d{2})$/);
      if (dutyMatch && request.method === "GET") {
        const month = dutyMatch[1];
        const data = await getCombinedDuty(month);
        if ((!data.staff || !data.staff.length) && (!data.doctorData || !Object.keys(data.doctorData).length)) return errorResponse("근무 데이터를 찾을 수 없습니다.", 404);
        return new Response(JSON.stringify(data), {status:200,headers:{...corsHeaders,"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
      }

      /*
       * ADMIN DUTY UPDATE
       * 근무표 조회는 공개, 수정은 관리자 로그인만 허용합니다.
       */
            /*
       * ADMIN DUTY PERSON PATCH
       * 특정 직원 1명만 교체합니다. 다른 직원 데이터는 유지합니다.
       */
      const dutyPersonMatch = url.pathname.match(/^\/api\/duty\/(\d{4}-\d{2})\/(nurses|assistants)\/([^/]+)$/);
      if (dutyPersonMatch && request.method === "PUT") {
        const role = await getAuthRole(request, env);
        if (role !== "admin") return errorResponse("관리자 권한이 필요합니다.", 403);
        const month = dutyPersonMatch[1];
        const section = dutyPersonMatch[2];
        const name = decodeURIComponent(dutyPersonMatch[3]);
        let body;
        try { body = await request.json(); } catch (_) { return errorResponse("잘못된 근무 데이터입니다.", 400); }
        if (!body || !Array.isArray(body.shifts) || body.shifts.length !== 31) {
          return errorResponse("근무 데이터는 31일 배열이어야 합니다.",400);
        }
        const expectedRole = section === "nurses" ? "n" : "a";
        const current = await readDutySection(month, section);
        if (!Array.isArray(current)) return errorResponse("기존 근무 데이터를 찾을 수 없습니다.",404);
        const index = current.findIndex(s => Array.isArray(s) && s[0] === expectedRole && s[1] === name);
        if (index < 0) return errorResponse("해당 직원을 찾을 수 없습니다.",404);
        await backupDuty(month);
        await backupDutySection(month, section);
        const value = current.map((s,i) => i === index ? [s[0], s[1], body.shifts] : s);
        const changed = JSON.stringify(current) !== JSON.stringify(value);
        if (changed) {
          await env.FILES.put("duty-sections/" + month + "/" + section + ".json", JSON.stringify(value), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
          const updatedAt = await readDutyUpdatedAt(month);
          updatedAt[section] = new Date().toISOString();
          await env.FILES.put("duty-sections/" + month + "/_updated-at.json", JSON.stringify(updatedAt), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
        }
        return jsonResponse({ok:true, month, section, name, changed});
      }

if (dutySectionMatch && request.method === "PUT") {
        const role = await getAuthRole(request, env);
        if (role !== "admin") return errorResponse("관리자 권한이 필요합니다.", 403);
        const month = dutySectionMatch[1];
        const section = dutySectionMatch[2];
        let body;
        try { body = await request.json(); } catch (_) { return errorResponse("잘못된 근무 데이터입니다.", 400); }
        if (!section) return errorResponse("저장할 근무 구역이 지정되지 않았습니다.",400);
        await backupDuty(month);
        await backupDutySection(month, section);
        let value = body;
        if (section === "nurses" || section === "assistants") {
          if (!Array.isArray(body)) return errorResponse("직원 근무 데이터 형식이 올바르지 않습니다.",400);
          const expectedRole = section === "nurses" ? "n" : "a";
          if (body.some(s=>!Array.isArray(s)||s[0]!==expectedRole||typeof s[1]!=="string"||!Array.isArray(s[2]))) return errorResponse("잘못된 직원 데이터가 포함되어 있습니다.",400);
        } else if (section === "pa" || section === "emt") {
          if (!Array.isArray(body)) return errorResponse("근무 데이터 형식이 올바르지 않습니다.",400);
        } else if (section === "doctors") {
          if (!body || typeof body !== "object" || Array.isArray(body)) return errorResponse("의사 근무 데이터 형식이 올바르지 않습니다.",400);
          delete body.pa; delete body.emt;
        }
        const previousValue = await readDutySection(month, section);
        const changed = JSON.stringify(previousValue) !== JSON.stringify(value);
        await env.FILES.put("duty-sections/" + month + "/" + section + ".json", JSON.stringify(value), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
        const updatedAt = await readDutyUpdatedAt(month);
        if (changed) {
          updatedAt[section] = new Date().toISOString();
          await env.FILES.put("duty-sections/" + month + "/_updated-at.json", JSON.stringify(updatedAt), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
        }
        return jsonResponse({ok:true, month, section, changed, updatedAt:updatedAt[section]});
      }

      /* 구버전 전체 저장 API는 더 이상 사용하지 않습니다. */

      /*
       * 인증 확인
       */
      const authRole = await getAuthRole(request, env);

      if (!authRole) {
        return errorResponse(
          "로그인이 필요합니다.",
          401
        );
      }

      const requireAdmin = function() {
        if (authRole !== "admin") {
          return errorResponse("관리자 권한이 필요합니다.", 403);
        }
        return null;
      };

      /*
       * DREAM IMAGE
       * 예전 GitHub raw 이미지가 남아 있어도 실제 이미지는 R2에서 제공합니다.
       */
      const dreamImageMatch = url.pathname.match(/^\/api\/dream-image\/([^/]+)$/);
      if (dreamImageMatch && request.method === "GET") {
        const dreamId = decodeURIComponent(dreamImageMatch[1]);

        if (!validNoteId(dreamId)) {
          return errorResponse("잘못된 꿈 이미지 ID입니다.", 400);
        }

        const imagePrefix = "__dream-images__/";
        let imageObject = await env.FILES.get(
          imagePrefix + dreamId + ".jpg"
        );
        let contentType = "image/jpeg";

        if (!imageObject) {
          imageObject = await env.FILES.get(
            imagePrefix + dreamId + ".webp"
          );
          contentType = "image/webp";
        }

        if (!imageObject) {
          return errorResponse("꿈 이미지를 찾을 수 없습니다.", 404);
        }

        return new Response(imageObject.body, {
          status: 200,
          headers: {
            ...corsHeaders,
            "Content-Type": contentType,
            "Cache-Control": "private, max-age=3600"
          }
        });
      }

      /*
       * FILE LIST
       */
      if (
        url.pathname === "/api/files" &&
        request.method === "GET"
      ) {
        const prefix =
          url.searchParams.get("prefix") || "";

        const result =
          await env.FILES.list({
            prefix: prefix,
            delimiter: "/",
            limit: 1000
          });

        // 내부 전용 저장 영역은 업무 파일 목록에 노출하지 않습니다.
        if (!prefix) {
          result.delimitedPrefixes = result.delimitedPrefixes.filter(function(folder) {
            return folder !== DREAMS_PREFIX &&
                   folder !== NOTES_PREFIX &&
                   folder !== EVENTS_PREFIX;
          });
        }

        const folders = [];

        for (
          let i = 0;
          i < result.delimitedPrefixes.length;
          i++
        ) {
          const folder =
            result.delimitedPrefixes[i];

          const folderName =
            folder
              .slice(prefix.length)
              .replace(/\/$/, "");

          const hiddenFolderNames = [
            "__notes__",
            "__calendar__",
            "notes",
            "note",
            "calendar"
          ];

          if (
            folder.startsWith(NOTES_PREFIX) ||
            folder.startsWith(EVENTS_PREFIX) ||
            hiddenFolderNames.indexOf(folderName.toLowerCase()) !== -1
          ) {
            continue;
          }

          folders.push({
            type: "folder",
            name: folderName,
            prefix: folder
          });
        }

        const files = [];

        for (
          let i = 0;
          i < result.objects.length;
          i++
        ) {
          const object =
            result.objects[i];

          const relativeKey = object.key.slice(prefix.length);
          const firstPart = relativeKey.split("/")[0].toLowerCase();
          const hiddenFolderNames = [
            "__notes__",
            "__calendar__",
            "notes",
            "note",
            "calendar"
          ];

          if (
            object.key === prefix ||
            object.key.startsWith(NOTES_PREFIX) ||
            object.key.startsWith(EVENTS_PREFIX) ||
            hiddenFolderNames.indexOf(firstPart) !== -1
          ) {
            continue;
          }
                    files.push({
            type: "file",
            key: object.key,
            name: getOriginalName(object),
            size: object.size || 0,
            uploaded: object.uploaded
          });
        }

        return jsonResponse({
          folders: folders,
          files: files
        });
      }

      /*
       * STORAGE
       */
      if (
        url.pathname === "/api/usage" &&
        request.method === "GET"
      ) {
        const used =
          await getStorageUsage(env);

        return jsonResponse({
          used: used,
          max: MAX_STORAGE
        });
      }

      /*
       * UPLOAD
       */
      if (
        url.pathname === "/api/upload" &&
        request.method === "POST"
      ) {
        const adminError = requireAdmin();
        if (adminError) return adminError;
        const formData =
          await request.formData();

        const file =
          formData.get("file");

        const folder =
          formData.get("folder") || "";

        // 폴더 드롭 시 하위 경로를 유지합니다.
        // 클라이언트가 전달한 상대 경로에서 위험한 경로 요소는 제거합니다.
        const relativePath = String(formData.get("relativePath") || "");
        const safeRelativeParts = relativePath
          .replace(/\\/g, "/")
          .split("/")
          .filter(function(part) {
            return part && part !== "." && part !== "..";
          });
        const relativeFolder = safeRelativeParts
          .slice(0, -1)
          .join("/");

        if (!(file instanceof File)) {
          return errorResponse(
            "파일이 없습니다.",
            400
          );
        }

        const currentUsage =
          await getStorageUsage(env);

        if (
          currentUsage + file.size >
          MAX_STORAGE
        ) {
          return errorResponse(
            "저장공간 9GB를 초과합니다.",
            413
          );
        }

        const safeFolder =
          cleanFolder(folder);
        const safeRelativeFolder =
          relativeFolder
            .split("/")
            .filter(function(part) {
              return part && part !== "." && part !== "..";
            })
            .join("/");

        let targetFolder = safeFolder;

        if (safeRelativeFolder) {
          targetFolder = targetFolder
            ? targetFolder + "/" + safeRelativeFolder
            : safeRelativeFolder;
        }

        let key;

        if (targetFolder) {
          key =
            targetFolder +
            "/" +
            Date.now() +
            "-" +
            file.name;
        } else {
          key =
            Date.now() +
            "-" +
            file.name;
        }

        await env.FILES.put(
          key,
          file.stream(),
          {
            httpMetadata: {
              contentType:
                file.type ||
                "application/octet-stream"
            },
            customMetadata: {
              originalName: file.name
            }
          }
        );

        return jsonResponse({
          ok: true,
          key: key,
          name: file.name,
          size: file.size
        });
      }

      /*
       * CREATE FOLDER
       */
      if (
        url.pathname === "/api/folder" &&
        request.method === "POST"
      ) {
        const adminError = requireAdmin();
        if (adminError) return adminError;
        const body =
          await request.json();

        const parent =
          cleanFolder(body.parent);

        const name =
          String(body.name || "")
            .trim();

        if (!name) {
          return errorResponse(
            "폴더 이름을 입력하세요.",
            400
          );
        }

        if (
          name.includes("/") ||
          name.includes("\\") ||
          name === "." ||
          name === ".."
        ) {
          return errorResponse(
            "사용할 수 없는 폴더 이름입니다.",
            400
          );
        }

        let prefix;

        if (parent) {
          prefix =
            parent +
            "/" +
            name +
            "/";
        } else {
          prefix =
            name +
            "/";
        }

        await env.FILES.put(
          prefix,
          new Uint8Array(0),
          {
            customMetadata: {
              folder: "true"
            }
          }
        );

        return jsonResponse({
          ok: true,
          prefix: prefix
        });
      }

      /*
       * MOVE FILE
       */
      if (
        url.pathname === "/api/move" &&
        request.method === "POST"
      ) {
        const adminError = requireAdmin();
        if (adminError) return adminError;
        const body =
          await request.json();

        const oldKey =
          String(body.key || "");

        const destination =
          cleanFolder(
            body.destinationFolder
          );

        if (!oldKey) {
          return errorResponse(
            "파일 키가 없습니다.",
            400
          );
        }

        const object =
          await env.FILES.get(oldKey);

        if (!object) {
          return errorResponse(
            "파일을 찾을 수 없습니다.",
            404
          );
        }

        const filename =
          getOriginalName(object);

        let newKey;

        if (destination) {
          newKey =
            destination +
            "/" +
            Date.now() +
            "-" +
            filename;
        } else {
          newKey =
            Date.now() +
            "-" +
            filename;
        }

        await env.FILES.put(
          newKey,
          object.body,
          {
            httpMetadata:
              object.httpMetadata,
            customMetadata:
              object.customMetadata
          }
        );

        await env.FILES.delete(
          oldKey
        );

        return jsonResponse({
          ok: true,
          oldKey: oldKey,
          newKey: newKey
        });
      }

      /*
       * MOVE FOLDER
       * 폴더 전체를 다른 폴더로 이동
       */
      if (
        url.pathname === "/api/move-folder" &&
        request.method === "POST"
      ) {
        const body = await request.json();

        const source = cleanFolder(body.sourceFolder);
        const destination = cleanFolder(body.destinationFolder);

        if (!source) {
          return errorResponse(
            "이동할 폴더가 없습니다.",
            400
          );
        }

        const sourcePrefix = source + "/";
        const destinationPrefix =
          destination ? destination + "/" + source.split("/").pop() + "/" : source.split("/").pop() + "/";

        if (
          destinationPrefix === sourcePrefix ||
          destinationPrefix.startsWith(sourcePrefix)
        ) {
          return errorResponse(
            "폴더를 자기 자신이나 하위 폴더로 이동할 수 없습니다.",
            400
          );
        }

        const result = await env.FILES.list({
          prefix: sourcePrefix
        });

        for (let i = 0; i < result.objects.length; i++) {
          const object = result.objects[i];

          const relativeKey =
            object.key.slice(sourcePrefix.length);

          const newKey =
            destinationPrefix + relativeKey;

          const sourceObject =
            await env.FILES.get(object.key);

          if (!sourceObject) {
            continue;
          }

          await env.FILES.put(
            newKey,
            sourceObject.body,
            {
              httpMetadata:
                sourceObject.httpMetadata,
              customMetadata:
                sourceObject.customMetadata
            }
          );
        }

        let cursor =
          result.truncated
            ? result.cursor
            : undefined;

        while (cursor) {
          const nextResult = await env.FILES.list({
            prefix: sourcePrefix,
            cursor: cursor
          });

          for (let i = 0; i < nextResult.objects.length; i++) {
            const object = nextResult.objects[i];

            const relativeKey =
              object.key.slice(sourcePrefix.length);

            const newKey =
              destinationPrefix + relativeKey;

            const sourceObject =
              await env.FILES.get(object.key);

            if (!sourceObject) {
              continue;
            }

            await env.FILES.put(
              newKey,
              sourceObject.body,
              {
                httpMetadata:
                  sourceObject.httpMetadata,
                customMetadata:
                  sourceObject.customMetadata
              }
            );
          }

          cursor =
            nextResult.truncated
              ? nextResult.cursor
              : undefined;
        }

        const deleteResult = await env.FILES.list({
          prefix: sourcePrefix
        });

        for (let i = 0; i < deleteResult.objects.length; i++) {
          await env.FILES.delete(
            deleteResult.objects[i].key
          );
        }

        let deleteCursor =
          deleteResult.truncated
            ? deleteResult.cursor
            : undefined;

        while (deleteCursor) {
          const nextDelete = await env.FILES.list({
            prefix: sourcePrefix,
            cursor: deleteCursor
          });

          for (let i = 0; i < nextDelete.objects.length; i++) {
            await env.FILES.delete(
              nextDelete.objects[i].key
            );
          }

          deleteCursor =
            nextDelete.truncated
              ? nextDelete.cursor
              : undefined;
        }

        return jsonResponse({
          ok: true,
          sourceFolder: source,
          destinationFolder: destination
        });
      }
            /*
       * RENAME FOLDER
       */
      if (
        url.pathname === "/api/rename-folder" &&
        request.method === "POST"
      ) {
        const body = await request.json();

        const source = cleanFolder(body.sourceFolder);
        const newName = String(body.newName || "").trim();

        if (!source) {
          return errorResponse(
            "이름을 변경할 폴더가 없습니다.",
            400
          );
        }

        if (
          !newName ||
          newName.includes("/") ||
          newName.includes("\\") ||
          newName === "." ||
          newName === ".."
        ) {
          return errorResponse(
            "사용할 수 없는 폴더 이름입니다.",
            400
          );
        }

        const parts =
          source.split("/").filter(Boolean);

        parts.pop();

        const parent =
          parts.length
            ? parts.join("/") + "/"
            : "";

        const destination =
          parent + newName;

        const sourcePrefix = source + "/";
        const destinationPrefix = destination + "/";

        if (
          sourcePrefix === destinationPrefix ||
          destinationPrefix.startsWith(sourcePrefix)
        ) {
          return errorResponse(
            "잘못된 폴더 이름입니다.",
            400
          );
        }

        const result = await env.FILES.list({
          prefix: sourcePrefix
        });

        for (let i = 0; i < result.objects.length; i++) {
          const object = result.objects[i];

          const relativeKey =
            object.key.slice(sourcePrefix.length);

          const newKey =
            destinationPrefix + relativeKey;

          const sourceObject =
            await env.FILES.get(object.key);

          if (!sourceObject) {
            continue;
          }

          await env.FILES.put(
            newKey,
            sourceObject.body,
            {
              httpMetadata:
                sourceObject.httpMetadata,
              customMetadata:
                sourceObject.customMetadata
            }
          );
        }

        let cursor =
          result.truncated
            ? result.cursor
            : undefined;

        while (cursor) {
          const nextResult = await env.FILES.list({
            prefix: sourcePrefix,
            cursor: cursor
          });

          for (let i = 0; i < nextResult.objects.length; i++) {
            const object = nextResult.objects[i];

            const relativeKey =
              object.key.slice(sourcePrefix.length);

            const newKey =
              destinationPrefix + relativeKey;

            const sourceObject =
              await env.FILES.get(object.key);

            if (!sourceObject) {
              continue;
            }

            await env.FILES.put(
              newKey,
              sourceObject.body,
              {
                httpMetadata:
                  sourceObject.httpMetadata,
                customMetadata:
                  sourceObject.customMetadata
              }
            );
          }

          cursor =
            nextResult.truncated
              ? nextResult.cursor
              : undefined;
        }

        const deleteResult = await env.FILES.list({
          prefix: sourcePrefix
        });

        for (let i = 0; i < deleteResult.objects.length; i++) {
          await env.FILES.delete(
            deleteResult.objects[i].key
          );
        }

        let deleteCursor =
          deleteResult.truncated
            ? deleteResult.cursor
            : undefined;

        while (deleteCursor) {
          const nextDelete = await env.FILES.list({
            prefix: sourcePrefix,
            cursor: deleteCursor
          });

          for (let i = 0; i < nextDelete.objects.length; i++) {
            await env.FILES.delete(
              nextDelete.objects[i].key
            );
          }

          deleteCursor =
            nextDelete.truncated
              ? nextDelete.cursor
              : undefined;
        }

        await env.FILES.put(
          destinationPrefix,
          new Uint8Array(0),
          {
            customMetadata: {
              folder: "true"
            }
          }
        );

        return jsonResponse({
          ok: true,
          sourceFolder: source,
          destinationFolder: destination
        });
      }

      /*
       * DOWNLOAD
       */
      if (
        url.pathname === "/api/download" &&
        request.method === "GET"
      ) {
        const key =
          url.searchParams.get("key");

        if (!key) {
          return errorResponse(
            "파일 키가 없습니다.",
            400
          );
        }

        const object =
          await env.FILES.get(key);

        if (!object) {
          return errorResponse(
            "파일을 찾을 수 없습니다.",
            404
          );
        }

        const filename =
          getOriginalName(object);

        let contentType =
          "application/octet-stream";

        if (
          object.httpMetadata &&
          object.httpMetadata.contentType
        ) {
          contentType =
            object.httpMetadata.contentType;
        }

        return new Response(
          object.body,
          {
            status: 200,
            headers: {
              ...corsHeaders,
              "Content-Type":
                contentType,
              "Content-Disposition":
                "attachment; filename*=UTF-8''" +
                encodeURIComponent(
                  filename
                ),
              "X-Download-Filename":
                encodeURIComponent(filename)
            }
          }
        );
      }

      /*
       * DELETE FILE
       */
      if (
        url.pathname === "/api/file" &&
        request.method === "DELETE"
      ) {
        const adminError = requireAdmin();
        if (adminError) return adminError;
        const key =
          url.searchParams.get("key");

        const password =
          url.searchParams.get(
            "password"
          ) || "";

        if (!key) {
          return errorResponse(
            "파일 키가 없습니다.",
            400
          );
        }

        if (
          password !==
          env.AUTH_PASSWORD
        ) {
          return errorResponse(
            "DELETE_PASSWORD_INVALID",
            403
          );
        }

        await env.FILES.delete(key);

        return jsonResponse({
          ok: true
        });
      }

      /*
       * DELETE FOLDER
       */
      if (
        url.pathname === "/api/folder" &&
        request.method === "DELETE"
      ) {
        const adminError = requireAdmin();
        if (adminError) return adminError;
        const prefix =
          url.searchParams.get(
            "prefix"
          );

        const password =
          url.searchParams.get(
            "password"
          ) || "";

        if (!prefix) {
          return errorResponse(
            "폴더 경로가 없습니다.",
            400
          );
        }

        if (
          password !==
          env.AUTH_PASSWORD
        ) {
          return errorResponse(
            "DELETE_PASSWORD_INVALID",
            403
          );
        }

        let cursor = undefined;

        do {
          const options = {
            prefix: prefix,
            limit: 1000
          };

          if (cursor) {
            options.cursor = cursor;
          }

          const result =
            await env.FILES.list(
              options
            );

          if (
            result.objects.length > 0
          ) {
            const keys =
              result.objects.map(
                function(object) {
                  return object.key;
                }
              );

            await env.FILES.delete(
              keys
            );
          }

          cursor =
            result.truncated
              ? result.cursor
              : undefined;

        } while (cursor);

        return jsonResponse({
          ok: true
        });
      }

      /*
       * DREAM RECORDS LIST
       */
      if (
        url.pathname === "/api/dreams" &&
        request.method === "GET"
      ) {
        const result = await env.FILES.list({
          prefix: DREAMS_PREFIX,
          limit: 1000
        });

        const dreams = [];

        for (let i = 0; i < result.objects.length; i++) {
          const object = result.objects[i];

          try {
            const dreamObject = await env.FILES.get(object.key);
            if (!dreamObject) continue;

            const dream = JSON.parse(await dreamObject.text());

            if (
              typeof dream.image === "string" &&
              dream.image.indexOf(
                "https://raw.githubusercontent.com/ikjoo123/ikjoo123.github.io/main/dream-"
              ) === 0
            ) {
              dream.image =
                "/api/dream-image/" +
                encodeURIComponent(dream.id);
            }

            dreams.push(dream);
          } catch (error) {
          }
        }

        dreams.sort(function(a, b) {
          return String(b.date || "").localeCompare(String(a.date || ""));
        });

        return jsonResponse({
          dreams: dreams
        });
      }

      /*
       * SAVE DREAM RECORD
       */
      if (
        url.pathname === "/api/dreams" &&
        request.method === "POST"
      ) {
        const adminError = requireAdmin();
        if (adminError) return adminError;
        const body = await request.json();

        const id = String(body.id || "").trim();
        const date = String(body.date || "").trim();
        const title = cleanText(body.title, 200);
        const content = cleanText(body.content, 30000);
        const image = String(body.image || "");

        if (!/^\d{4}\.\d{2}\.\d{2}$/.test(date)) {
          return errorResponse("잘못된 날짜입니다.", 400);
        }

        if (!title) {
          return errorResponse("꿈 제목을 입력하세요.", 400);
        }

        if (!content) {
          return errorResponse("꿈 내용을 입력하세요.", 400);
        }

        if (image.length > 6 * 1024 * 1024) {
          return errorResponse("꿈 이미지가 너무 큽니다.", 413);
        }

        let dreamId = id;
        let createdAt = new Date().toISOString();

        if (id) {
          if (!validNoteId(id)) {
            return errorResponse("잘못된 꿈 기록 ID입니다.", 400);
          }

          const oldObject = await env.FILES.get(
            DREAMS_PREFIX + id + ".json"
          );

          if (oldObject) {
            try {
              const oldDream = JSON.parse(await oldObject.text());
              createdAt = oldDream.createdAt || createdAt;
            } catch (error) {
            }
          }
        } else {
          dreamId = Date.now() + "-" + crypto.randomUUID();
        }

        const dream = {
          id: dreamId,
          date: date,
          title: title,
          content: content,
          image: image,
          createdAt: createdAt,
          updatedAt: new Date().toISOString()
        };

        await env.FILES.put(
          DREAMS_PREFIX + dreamId + ".json",
          JSON.stringify(dream),
          {
            httpMetadata: {
              contentType: "application/json; charset=utf-8"
            }
          }
        );

        return jsonResponse({
          ok: true,
          dream: dream
        });
      }

      /*
       * DELETE DREAM RECORD
       */
      if (
        url.pathname === "/api/dreams" &&
        request.method === "DELETE"
      ) {
        const adminError = requireAdmin();
        if (adminError) return adminError;
        const id = url.searchParams.get("id");

        if (!validNoteId(id)) {
          return errorResponse("잘못된 꿈 기록 ID입니다.", 400);
        }

        await env.FILES.delete(
          DREAMS_PREFIX + id + ".json"
        );

        return jsonResponse({
          ok: true
        });
      }

      /*
       * CALENDAR EVENTS LIST
       */
      if (
        url.pathname === "/api/events" &&
        request.method === "GET"
      ) {
        const result =
          await env.FILES.list({
            prefix: EVENTS_PREFIX,
            limit: 1000
          });

        const events = [];

        for (
          let i = 0;
          i < result.objects.length;
          i++
        ) {
          const object =
            result.objects[i];

          try {
            const eventObject =
              await env.FILES.get(object.key);

            if (!eventObject) {
              continue;
            }

            const event =
              JSON.parse(
                await eventObject.text()
              );

            events.push(event);
          } catch (error) {
          }
        }

        events.sort(
          function(a, b) {
            return (
              String(a.date || "") + String(a.time || "")
            ).localeCompare(
              String(b.date || "") + String(b.time || "")
            );
          }
        );

        return jsonResponse({
          events: events
        });
      }

      /*
       * SAVE CALENDAR EVENT
       */
      if (
        url.pathname === "/api/events" &&
        request.method === "POST"
      ) {
        const adminError = requireAdmin();
        if (adminError) return adminError;
        const body =
          await request.json();

        const id =
          String(body.id || "").trim();

        const date =
          String(body.date || "").trim();

        const time =
          String(body.time || "").trim();

        const title =
          cleanText(body.title, 200);

        const text =
          cleanText(body.text, 5000);

        const colors = [
          "yellow",
          "green",
          "blue",
          "purple",
          "pink",
          "gray"
        ];

        const color =
          colors.includes(body.color)
            ? body.color
            : "yellow";

        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          return errorResponse(
            "잘못된 날짜입니다.",
            400
          );
        }

        if (time && !/^\d{2}:\d{2}$/.test(time)) {
          return errorResponse(
            "잘못된 시간입니다.",
            400
          );
        }

        if (!title) {
          return errorResponse(
            "일정 제목을 입력하세요.",
            400
          );
        }

        let eventId = id;
        let createdAt =
          new Date().toISOString();

        if (id) {
          if (!validNoteId(id)) {
            return errorResponse(
              "잘못된 일정 ID입니다.",
              400
            );
          }

          const oldObject =
            await env.FILES.get(
              EVENTS_PREFIX + id + ".json"
            );

          if (oldObject) {
            try {
              const oldEvent =
                JSON.parse(
                  await oldObject.text()
                );

              createdAt =
                oldEvent.createdAt ||
                createdAt;
            } catch (error) {
            }
          }
        } else {
          eventId =
            Date.now() +
            "-" +
            crypto.randomUUID();
        }

        const event = {
          id: eventId,
          date: date,
          time: time,
          title: title,
          text: text,
          color: color,
          createdAt: createdAt,
          updatedAt:
            new Date().toISOString()
        };

        await env.FILES.put(
          EVENTS_PREFIX + eventId + ".json",
          JSON.stringify(event),
          {
            httpMetadata: {
              contentType:
                "application/json; charset=utf-8"
            }
          }
        );

        return jsonResponse({
          ok: true,
          event: event
        });
      }

          /*
       * DELETE CALENDAR EVENT
       */
      if (
        url.pathname === "/api/events" &&
        request.method === "DELETE"
      ) {
        const adminError = requireAdmin();
        if (adminError) return adminError;
        const id =
          url.searchParams.get("id");

        if (!validNoteId(id)) {
          return errorResponse(
            "잘못된 일정 ID입니다.",
            400
          );
        }

        await env.FILES.delete(
          EVENTS_PREFIX + id + ".json"
        );

        return jsonResponse({
          ok: true
        });
      }

      /*
       * NOTES LIST
       */
      if (
        url.pathname === "/api/notes" &&
        request.method === "GET"
      ) {
        const result =
          await env.FILES.list({
            prefix: NOTES_PREFIX,
            limit: 1000
          });

        const notes = [];

        for (
          let i = 0;
          i < result.objects.length;
          i++
        ) {
          const object =
            result.objects[i];

          try {
            const noteObject =
              await env.FILES.get(
                object.key
              );

            if (!noteObject) {
              continue;
            }

            const note =
              JSON.parse(
                await noteObject.text()
              );

            if (!note.color) {
              note.color = "yellow";
            }

            if (!note.title) {
              note.title = "";
            }

            notes.push(note);
          } catch (error) {
          }
        }

        notes.sort(
          function(a, b) {
            return (
              new Date(
                b.updatedAt ||
                b.createdAt
              ) -
              new Date(
                a.updatedAt ||
                a.createdAt
              )
            );
          }
        );

        return jsonResponse({
          notes: notes
        });
      }

      /*
       * SAVE NOTE
       */
      if (
        url.pathname === "/api/notes" &&
        request.method === "POST"
      ) {
        const adminError = requireAdmin();
        if (adminError) return adminError;
        const body =
          await request.json();

        const id =
          String(body.id || "")
            .trim();

        const title =
          cleanText(
            body.title,
            200
          );

        const text =
          cleanText(
            body.text,
            20000
          );

        const colors = [
          "yellow",
          "green",
          "blue",
          "purple",
          "pink",
          "gray"
        ];

        const color =
          colors.includes(
            body.color
          )
            ? body.color
            : "yellow";

        if (!title && !text) {
          return errorResponse(
            "메모 내용을 입력하세요.",
            400
          );
        }

        let noteId = id;
        let createdAt =
          new Date().toISOString();

        if (id) {
          if (!validNoteId(id)) {
            return errorResponse(
              "잘못된 메모 ID입니다.",
              400
            );
          }

          const oldObject =
            await env.FILES.get(
              NOTES_PREFIX +
              id +
              ".json"
            );

          if (oldObject) {
            try {
              const oldNote =
                JSON.parse(
                  await oldObject.text()
                );

              createdAt =
                oldNote.createdAt ||
                createdAt;
            } catch (error) {
            }
          }
        } else {
          noteId =
            Date.now() +
            "-" +
            crypto.randomUUID();
        }

        const note = {
          id: noteId,
          title: title,
          text: text,
          color: color,
          createdAt: createdAt,
          updatedAt:
            new Date().toISOString()
        };

        await env.FILES.put(
          NOTES_PREFIX +
          noteId +
          ".json",
          JSON.stringify(note),
          {
            httpMetadata: {
              contentType:
                "application/json; charset=utf-8"
            }
          }
        );

        return jsonResponse({
          ok: true,
          note: note
        });
      }

      /*
       * DELETE NOTE
       */
      if (
        url.pathname === "/api/notes" &&
        request.method === "DELETE"
      ) {
        const adminError = requireAdmin();
        if (adminError) return adminError;
        const id =
          url.searchParams.get("id");

        if (!validNoteId(id)) {
          return errorResponse(
            "잘못된 메모 ID입니다.",
            400
          );
        }

        await env.FILES.delete(
          NOTES_PREFIX +
          id +
          ".json"
        );

        return jsonResponse({
          ok: true
        });
      }

      /* ONE-TIME SAFE PATCH: 2026-10 송송지 */
      try {
        const markerKey = "duty-sections/2026-10/.song-song-ji-patched";
        const marker = await env.FILES.get(markerKey);
        if (!marker) {
          const month = "2026-10"; const section = "nurses"; const name = "송송지";
          const shifts = ["D","D","X","X","X","D","D","D","N","N","X","X","X","D1","D","D","X","D","E","N","N","X","X","E2","E","E","E","X","X","E","E"];
          const current = await readDutySection(month, section);
          if (Array.isArray(current)) {
            const index = current.findIndex(s => Array.isArray(s) && s[0] === "n" && s[1] === name);
            if (index >= 0) {
              const value = current.map((s,i) => i === index ? [s[0], s[1], shifts] : s);
              if (JSON.stringify(current) !== JSON.stringify(value)) {
                await backupDuty(month);
                await backupDutySection(month, section);
                await env.FILES.put("duty-sections/" + month + "/" + section + ".json", JSON.stringify(value), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
                const updatedAt = await readDutyUpdatedAt(month);
                updatedAt[section] = new Date().toISOString();
                await env.FILES.put("duty-sections/" + month + "/_updated-at.json", JSON.stringify(updatedAt), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
              }
              await env.FILES.put(markerKey, JSON.stringify({ok:true,name,month,appliedAt:new Date().toISOString()}), {httpMetadata:{contentType:"application/json; charset=utf-8"}});
            }
          }
        }
      } catch (_) {}

      return jsonResponse({
        ok: true,
        message: "API OK"
      });

    } catch (error) {
      console.error(
        "WORKER ERROR:",
        error
      );

      return errorResponse(
        "Worker 내부 오류가 발생했습니다.",
        500
      );
    }
  }
};
