/* ================================================================
   spine-sleep-rig.js — self-contained Canvas2D Spine 4.2 rigid-part
   runtime for the sleeping cat rig (cat-sleep-v4).

   Zero CDN, zero WebGL, zero Function()/eval: runs purely on the
   existing local Canvas2D scene engine (assets/canvas-engine.js),
   so the cat renders identically even with hardware acceleration
   turned off.

   Coordinate mapping:
   - Spine root (0, 0) corresponds to (1250, 2220) in the 2500x2300
     rig master = (250, 444) in the game's 500x460 virtual frame
     (exact bottom-centre ground baseline, 5:1 scale).
   - Spine Y points up and positive rotation is CCW; Canvas2D Y
     points down and positive rotation is CW, so each part draws at
     (cx, -cy) rotated by (-angle).
   - During cross-fades (0 < opacity < 1), all parts composite at
     full alpha onto a reusable offscreen canvas before drawing at
     target opacity, eliminating internal overlap seam bleed.
   ================================================================ */
(function () {
  "use strict";

  var DEG2RAD = Math.PI / 180;
  var MASTER_W = 2500;
  var MASTER_H = 2300;
  var MASTER_ROOT_X = 1250;
  var MASTER_ROOT_Y = 2220;

  function colorCss(color, alpha) {
    var c = color == null ? 0xffffff : color;
    var r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
    return "rgba(" + r + "," + g + "," + b + "," + (alpha == null ? 1 : alpha) + ")";
  }

  function makeTintedCanvas(img, tint) {
    if (tint == null || tint === 0xffffff) return img;
    var w = img.naturalWidth || img.width || 1;
    var h = img.naturalHeight || img.height || 1;
    var cv = document.createElement("canvas");
    cv.width = w;
    cv.height = h;
    var c = cv.getContext("2d");
    c.drawImage(img, 0, 0, w, h);
    c.globalCompositeOperation = "multiply";
    c.fillStyle = colorCss(tint, 1);
    c.fillRect(0, 0, w, h);
    c.globalCompositeOperation = "destination-in";
    c.drawImage(img, 0, 0, w, h);
    return cv;
  }

  function sampleChannel(keys, time, prop) {
    if (!keys || !keys.length) return 0;
    var lo = 0, hi = keys.length - 1;
    if (time <= keys[lo].time) return keys[lo][prop] || 0;
    if (time >= keys[hi].time) return keys[hi][prop] || 0;
    while (hi > lo + 1) {
      var mid = (lo + hi) >> 1;
      if (time < keys[mid].time) hi = mid;
      else lo = mid;
    }
    var dt = keys[hi].time - keys[lo].time;
    var t = dt > 0 ? (time - keys[lo].time) / dt : 0;
    var v0 = keys[lo][prop] || 0;
    var v1 = keys[hi][prop] || 0;
    return v0 + (v1 - v0) * t;
  }

  function getSkinAttachments(rig) {
    if (!rig || !rig.skins) return null;
    if (Array.isArray(rig.skins)) {
      return rig.skins[0] && rig.skins[0].attachments ? rig.skins[0].attachments : null;
    }
    return rig.skins["default"] || null;
  }

  function validateRig(rig, clipName) {
    if (!rig || typeof rig !== "object") throw new Error("Missing rig JSON");
    if (!Array.isArray(rig.bones) || !rig.bones.length) throw new Error("Rig has no bones");
    if (!Array.isArray(rig.slots) || !rig.slots.length) throw new Error("Rig has no slots");
    var atts = getSkinAttachments(rig);
    if (!atts) throw new Error("Rig has no skin attachments");
    if (!rig.animations || !rig.animations[clipName] || !rig.animations[clipName].bones) {
      throw new Error("Rig missing animation clip: " + clipName);
    }
    for (var i = 0; i < rig.slots.length; i++) {
      var s = rig.slots[i];
      var sa = atts[s.name] && atts[s.name][s.attachment];
      if (!sa || !(sa.width > 0) || !(sa.height > 0)) {
        throw new Error("Rig missing valid region attachment for slot: " + s.name);
      }
    }
    return atts;
  }

  function computeClipDuration(rig, clips, clipName) {
    if (clips && clips[clipName] && clips[clipName].duration > 0) {
      return clips[clipName].duration;
    }
    var anim = rig.animations[clipName];
    var maxT = 0;
    if (anim && anim.bones) {
      var bNames = Object.keys(anim.bones);
      for (var i = 0; i < bNames.length; i++) {
        var tr = anim.bones[bNames[i]];
        var channels = ["rotate", "translate", "scale"];
        for (var j = 0; j < channels.length; j++) {
          var ks = tr[channels[j]];
          if (ks && ks.length) {
            var last = ks[ks.length - 1].time || 0;
            if (last > maxT) maxT = last;
          }
        }
      }
    }
    return maxT > 0 ? maxT : 2.5;
  }

  function createSleepRig(opts) {
    opts = opts || {};
    var basePath = (opts.basePath || "assets/cat-sleep-rig").replace(/\/+$/, "");
    var clipName = opts.clipName || "sleep";
    var tint = opts.tint == null ? 0xfff3e2 : opts.tint;
    var onError = typeof opts.onError === "function" ? opts.onError : null;
    var onReady = typeof opts.onReady === "function" ? opts.onReady : null;

    var node = new PIXI.Container();
    node.visible = false;

    /* Reusable offscreen canvas used ONLY while opacity is strictly between 0 and 1
       so overlapping skeletal parts fade cleanly as a single silhouette. */
    var fadeCanvas = null;
    var fadeCtx = null;
    var FADE_SCALE = 0.24; /* 2500*0.24 = 600px wide, 2300*0.24 = 552px tall */

    var inst = {
      node: node,
      state: "idle",       /* "idle" | "loading" | "ready" | "error" */
      lastError: null,
      rig: null,
      clips: null,
      attachments: null,
      duration: 2.5,
      parts: {},           /* slotName -> CanvasImageSource (tinted) */
      bonesOut: {},        /* boneName -> { x, y, cos, sin, angle } */
      regions: [],         /* evaluated slot draw commands */
      timeSec: 0,
      weight: 1,
      opacity: 0,
      forceFallback: false,
      drawCount: 0,
      simulateDrawError: false,

      isReady: function () {
        return !inst.forceFallback && inst.state === "ready" && !!inst.rig && inst.regions.length > 0;
      },

      fail: function (err) {
        inst.state = "error";
        inst.lastError = err ? (err.message || String(err)) : "Unknown rig error";
        node.visible = false;
        inst.opacity = 0;
        if (window.console) console.warn("[SpineSleepRig] Fallback to sprite atlas:", inst.lastError);
        if (onError) {
          try { onError(inst.lastError); } catch (e2) {}
        }
      },

      load: function () {
        if (inst.state === "loading" || inst.state === "ready" || inst.state === "error") return;
        inst.state = "loading";

        function loadPartsAndFinish(rigData, clipsData) {
          var atts;
          try {
            atts = validateRig(rigData, clipName);
          } catch (ve) {
            inst.fail(ve);
            return;
          }
          var slots = rigData.slots;
          var remaining = slots.length;
          var failed = false;
          var rawImgs = {};

          function onPartDone() {
            if (failed) return;
            remaining--;
            if (remaining > 0) return;
            try {
              var tinted = {};
              for (var k = 0; k < slots.length; k++) {
                var sn = slots[k].name;
                tinted[sn] = makeTintedCanvas(rawImgs[sn], tint);
              }
              inst.rig = rigData;
              inst.clips = clipsData || null;
              inst.attachments = atts;
              inst.duration = computeClipDuration(rigData, clipsData, clipName);
              inst.parts = tinted;
              inst.state = "ready";
              inst.evaluate(0, 1);
              if (onReady) {
                try { onReady(inst); } catch (re) {}
              }
            } catch (fe) {
              inst.fail(fe);
            }
          }

          for (var i = 0; i < slots.length; i++) {
            (function (slot) {
              var img = new Image();
              img.onload = function () {
                if (failed) return;
                if (!(img.naturalWidth > 0 && img.naturalHeight > 0)) {
                  failed = true;
                  inst.fail(new Error("Empty rig part image: " + slot.name));
                  return;
                }
                rawImgs[slot.name] = img;
                onPartDone();
              };
              img.onerror = function () {
                if (failed) return;
                failed = true;
                inst.fail(new Error("Failed to load rig part image: " + slot.name));
              };
              img.src = basePath + "/images/" + slot.attachment + ".png";
            })(slots[i]);
          }
        }

        function loadViaFetch() {
          if (typeof fetch !== "function") {
            inst.fail(new Error("fetch unavailable"));
            return;
          }
          Promise.all([
            fetch(basePath + "/rig.json").then(function (r) {
              if (!r.ok) throw new Error("rig.json HTTP " + r.status);
              return r.json();
            }),
            fetch(basePath + "/clips.json").then(function (r) {
              return r.ok ? r.json() : null;
            }).catch(function () { return null; })
          ]).then(function (res) {
            loadPartsAndFinish(res[0], res[1]);
          }).catch(function (err) {
            /* On local file:// protocol, browsers block fetch() via CORS; use the
               local bundled rig-data.js only for file:// so HTTP failures still test
               and trigger the sprite-atlas fallback cleanly. */
            if (window.location && window.location.protocol === "file:" &&
                window.__CAT_SLEEP_RIG_DATA && window.__CAT_SLEEP_RIG_DATA.rig) {
              loadPartsAndFinish(
                window.__CAT_SLEEP_RIG_DATA.rig,
                window.__CAT_SLEEP_RIG_DATA.clips || null
              );
              return;
            }
            inst.fail(err);
          });
        }

        if (window.location && window.location.protocol === "file:" &&
            window.__CAT_SLEEP_RIG_DATA && window.__CAT_SLEEP_RIG_DATA.rig) {
          loadPartsAndFinish(
            window.__CAT_SLEEP_RIG_DATA.rig,
            window.__CAT_SLEEP_RIG_DATA.clips || null
          );
        } else {
          loadViaFetch();
        }
      },

      evaluate: function (timeSec, weight) {
        if (inst.state !== "ready" || !inst.rig) return false;
        try {
          var rig = inst.rig;
          var dur = inst.duration > 0 ? inst.duration : 2.5;
          var t = ((timeSec % dur) + dur) % dur;
          var w = weight == null ? 1 : weight;
          inst.timeSec = t;
          inst.weight = w;

          var tracks = rig.animations[clipName].bones || {};
          var slotTracks = rig.animations[clipName].slots || null;
          var tf = inst.bonesOut;

          for (var i = 0; i < rig.bones.length; i++) {
            var b = rig.bones[i];
            var p = b.parent ? tf[b.parent] : null;
            var px = p ? p.x : 0;
            var py = p ? p.y : 0;
            var pCos = p ? p.cos : 1;
            var pSin = p ? p.sin : 0;
            var pAng = p ? p.angle : 0;

            var tr = tracks[b.name];
            var lx = (b.x || 0) + (tr && tr.translate ? w * sampleChannel(tr.translate, t, "x") : 0);
            var ly = (b.y || 0) + (tr && tr.translate ? w * sampleChannel(tr.translate, t, "y") : 0);
            var lRot = (b.rotation || 0) + (tr && tr.rotate ? w * sampleChannel(tr.rotate, t, "value") : 0);
            var ang = pAng + lRot * DEG2RAD;

            var out = tf[b.name];
            if (!out) { out = { x: 0, y: 0, cos: 1, sin: 0, angle: 0 }; tf[b.name] = out; }
            out.x = px + lx * pCos - ly * pSin;
            out.y = py + lx * pSin + ly * pCos;
            out.angle = ang;
            out.cos = Math.cos(ang);
            out.sin = Math.sin(ang);
          }

          var slots = rig.slots;
          var regs = inst.regions;
          if (regs.length !== slots.length) regs.length = slots.length;
          for (var j = 0; j < slots.length; j++) {
            var s = slots[j];
            var bt = tf[s.bone];
            var att = inst.attachments[s.name][s.attachment];
            var alpha = 1;
            if (slotTracks && slotTracks[s.name] && slotTracks[s.name].alpha && slotTracks[s.name].alpha.length) {
              var aKeys = slotTracks[s.name].alpha;
              if (t >= aKeys[0].time) alpha = sampleChannel(aKeys, t, "value");
            } else if (s.color && s.color.length >= 8) {
              alpha = parseInt(s.color.slice(6, 8), 16) / 255;
            }
            var cx = bt.x + att.x * bt.cos - att.y * bt.sin;
            var cy = bt.y + att.x * bt.sin + att.y * bt.cos;
            var rAng = bt.angle + (att.rotation || 0) * DEG2RAD;

            var rg = regs[j];
            if (!rg) { rg = {}; regs[j] = rg; }
            rg.name = s.name;
            rg.cx = cx;
            rg.cy = cy;
            rg.angle = rAng;
            rg.width = att.width;
            rg.height = att.height;
            rg.alpha = alpha;
          }
          return true;
        } catch (err) {
          inst.fail(err);
          return false;
        }
      },

      setOpacity: function (a) {
        var clamped = a < 0 ? 0 : (a > 1 ? 1 : a);
        inst.opacity = clamped;
        node.visible = inst.isReady() && clamped > 0.001;
      },

      getInfo: function () {
        var belly = inst.bonesOut.belly || null;
        return {
          state: inst.state,
          ready: inst.isReady(),
          forceFallback: inst.forceFallback,
          lastError: inst.lastError,
          bones: inst.rig ? inst.rig.bones.length : 0,
          slots: inst.rig ? inst.rig.slots.length : 0,
          duration: inst.duration,
          timeSec: inst.timeSec,
          opacity: inst.opacity,
          visible: node.visible,
          drawCount: inst.drawCount,
          bellyY: belly ? Math.round(belly.y * 10) / 10 : null
        };
      }
    };

    function drawParts(ctx) {
      var regs = inst.regions;
      for (var i = 0; i < regs.length; i++) {
        var rg = regs[i];
        if (!rg || rg.alpha <= 0) continue;
        var src = inst.parts[rg.name];
        if (!src) throw new Error("Missing part texture: " + rg.name);
        ctx.save();
        ctx.translate(rg.cx, -rg.cy);
        if (rg.angle) ctx.rotate(-rg.angle);
        if (rg.alpha < 1) ctx.globalAlpha *= rg.alpha;
        ctx.drawImage(src, -rg.width * 0.5, -rg.height * 0.5, rg.width, rg.height);
        ctx.restore();
      }
    }

    node._drawSelf = function (ctx) {
      if (!inst.isReady() || inst.opacity <= 0.001) return;
      try {
        if (inst.simulateDrawError) {
          inst.simulateDrawError = false;
          throw new Error("Simulated rig render failure");
        }
        if (inst.opacity >= 0.999) {
          drawParts(ctx);
        } else {
          if (!fadeCanvas) {
            fadeCanvas = document.createElement("canvas");
            fadeCanvas.width = Math.round(MASTER_W * FADE_SCALE);
            fadeCanvas.height = Math.round(MASTER_H * FADE_SCALE);
            fadeCtx = fadeCanvas.getContext("2d");
          }
          fadeCtx.setTransform(1, 0, 0, 1, 0, 0);
          fadeCtx.clearRect(0, 0, fadeCanvas.width, fadeCanvas.height);
          fadeCtx.imageSmoothingEnabled = true;
          fadeCtx.imageSmoothingQuality = "high";
          fadeCtx.setTransform(
            FADE_SCALE, 0, 0, FADE_SCALE,
            MASTER_ROOT_X * FADE_SCALE, MASTER_ROOT_Y * FADE_SCALE
          );
          drawParts(fadeCtx);
          fadeCtx.setTransform(1, 0, 0, 1, 0, 0);

          ctx.save();
          ctx.globalAlpha *= inst.opacity;
          ctx.drawImage(
            fadeCanvas,
            -MASTER_ROOT_X, -MASTER_ROOT_Y,
            MASTER_W, MASTER_H
          );
          ctx.restore();
        }
        inst.drawCount++;
      } catch (err) {
        inst.fail(err);
      }
    };

    return inst;
  }

  window.SpineSleepRig = {
    create: createSleepRig,
    MASTER_W: MASTER_W,
    MASTER_H: MASTER_H,
    MASTER_ROOT_X: MASTER_ROOT_X,
    MASTER_ROOT_Y: MASTER_ROOT_Y,
    RIG_TO_FRAME_SCALE: 0.2
  };
})();
