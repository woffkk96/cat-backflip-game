/* ================================================================
   canvas-engine.js — small self-contained Canvas2D scene engine.

   Exposes the subset of the PIXI API this game uses (Container,
   Graphics, Sprite, Text, Texture, Application, ticker) under the
   PIXI global, rendered entirely with Canvas2D.

   Why not real PixiJS: the CDN build left the stage cat-less
   whenever the CDN request failed/blocked, and the bundled
   pixi.js-legacy file builds code from strings (Function()),
   which private rendering refuses. Canvas2D also needs no WebGL,
   so it works with hardware acceleration off.
   ================================================================ */
(function () {
  "use strict";

  function colorCss(color, alpha) {
    if (typeof color === "string") return color;
    var c = color == null ? 0xffffff : color;
    var r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
    return "rgba(" + r + "," + g + "," + b + "," + (alpha == null ? 1 : alpha) + ")";
  }

  function Point(x, y) { this.x = x || 0; this.y = y || 0; }
  Point.prototype.set = function (x, y) {
    this.x = x || 0;
    this.y = (y == null ? this.x : y);
    return this;
  };
  Point.prototype.copyFrom = function (p) {
    this.x = p.x; this.y = p.y;
    return this;
  };
  Point.prototype.copyTo = function (p) {
    p.x = this.x; p.y = this.y;
    return p;
  };

  function Rectangle(x, y, w, h) {
    this.x = x || 0; this.y = y || 0;
    this.width = w || 0; this.height = h || 0;
  }

  /* ---------------- Texture ---------------- */
  function Texture(baseTexture, frame) {
    this.baseTexture = baseTexture || { source: null, width: 1, height: 1 };
    this.frame = frame || new Rectangle(0, 0, this.baseTexture.width, this.baseTexture.height);
    this.width = this.frame.width;
    this.height = this.frame.height;
    this._tintCache = {};
  }
  Texture.from = function (source) {
    var w = source.naturalWidth || source.width || 1;
    var h = source.naturalHeight || source.height || 1;
    return new Texture({ source: source, width: w, height: h });
  };
  Texture.EMPTY = new Texture({ source: null, width: 1, height: 1 });

  function tintedSource(tex, tint) {
    var src = tex.baseTexture.source;
    if (!src || tint == null || tint === 0xffffff) return src;
    var key = String(tint);
    if (tex._tintCache[key]) return tex._tintCache[key];
    var f = tex.frame;
    var cv = document.createElement("canvas");
    cv.width = Math.max(1, Math.round(f.width));
    cv.height = Math.max(1, Math.round(f.height));
    var c = cv.getContext("2d");
    c.drawImage(src, f.x, f.y, f.width, f.height, 0, 0, cv.width, cv.height);
    c.globalCompositeOperation = "multiply";
    c.fillStyle = colorCss(tint, 1);
    c.fillRect(0, 0, cv.width, cv.height);
    c.globalCompositeOperation = "destination-in";
    c.drawImage(src, f.x, f.y, f.width, f.height, 0, 0, cv.width, cv.height);
    tex._tintCache[key] = cv;
    return cv;
  }

  /* ---------------- Display objects ---------------- */
  function DisplayObject() {
    this.position = new Point(0, 0);
    this.scale = new Point(1, 1);
    this.rotation = 0;
    this.alpha = 1;
    this.visible = true;
    this.parent = null;
    this.children = [];
    var self = this;
    Object.defineProperty(this, "x", {
      get: function () { return self.position.x; },
      set: function (v) { self.position.x = v; }
    });
    Object.defineProperty(this, "y", {
      get: function () { return self.position.y; },
      set: function (v) { self.position.y = v; }
    });
  }
  DisplayObject.prototype.addChild = function (child) {
    if (child.parent) child.parent.removeChild(child);
    child.parent = this;
    this.children.push(child);
    return child;
  };
  DisplayObject.prototype.addChildAt = function (child, index) {
    if (child.parent) child.parent.removeChild(child);
    child.parent = this;
    this.children.splice(Math.max(0, Math.min(index, this.children.length)), 0, child);
    return child;
  };
  DisplayObject.prototype.removeChild = function (child) {
    var i = this.children.indexOf(child);
    if (i >= 0) { this.children.splice(i, 1); child.parent = null; }
    return child;
  };
  DisplayObject.prototype.destroy = function (opts) {
    if (this.parent) this.parent.removeChild(this);
    if (opts && opts.children) {
      var kids = this.children.slice();
      for (var i = 0; i < kids.length; i++) kids[i].destroy(opts);
    }
    this.children = [];
  };
  DisplayObject.prototype._drawSelf = function () {};
  DisplayObject.prototype._render = function (ctx) {
    if (!this.visible || this.alpha <= 0) return;
    ctx.save();
    ctx.translate(this.position.x, this.position.y);
    if (this.rotation) ctx.rotate(this.rotation);
    if (this.scale.x !== 1 || this.scale.y !== 1) ctx.scale(this.scale.x, this.scale.y);
    if (this.alpha !== 1) ctx.globalAlpha *= this.alpha;
    this._drawSelf(ctx);
    for (var i = 0; i < this.children.length; i++) this.children[i]._render(ctx);
    ctx.restore();
  };

  function Container() { DisplayObject.call(this); }
  Container.prototype = Object.create(DisplayObject.prototype);
  Container.prototype.constructor = Container;

  /* ---------------- Graphics ---------------- */
  function Graphics() {
    DisplayObject.call(this);
    this._ops = [];
    this._path = [];
    this._fill = null;                    /* {color, alpha} while beginFill active */
    this._line = { width: 0, color: 0, alpha: 1, cap: "butt" };
  }
  Graphics.prototype = Object.create(DisplayObject.prototype);
  Graphics.prototype.constructor = Graphics;

  Graphics.prototype._flushPath = function () {
    if (!this._path.length) return;
    this._ops.push({
      path: this._path,
      fill: this._fill ? { color: this._fill.color, alpha: this._fill.alpha } : null,
      line: this._line.width > 0
        ? { width: this._line.width, color: this._line.color, alpha: this._line.alpha, cap: this._line.cap }
        : null
    });
    this._path = [];
  };
  Graphics.prototype.clear = function () {
    this._ops = []; this._path = []; this._fill = null;
    this._line = { width: 0, color: 0, alpha: 1, cap: "butt" };
    return this;
  };
  Graphics.prototype.lineStyle = function (style) {
    this._flushPath();
    if (style == null || style === 0) {
      this._line = { width: 0, color: 0, alpha: 1, cap: "butt" };
    } else if (typeof style === "number") {
      this._line = {
        width: style,
        color: arguments[1] == null ? 0 : arguments[1],
        alpha: arguments[2] == null ? 1 : arguments[2],
        cap: "butt"
      };
    } else {
      this._line = {
        width: style.width || 0,
        color: style.color == null ? 0 : style.color,
        alpha: style.alpha == null ? 1 : style.alpha,
        cap: style.cap || "butt"
      };
    }
    return this;
  };
  Graphics.prototype.beginFill = function (color, alpha) {
    this._flushPath();
    this._fill = { color: color == null ? 0 : color, alpha: alpha == null ? 1 : alpha };
    return this;
  };
  Graphics.prototype.endFill = function () {
    this._flushPath();
    this._fill = null;
    return this;
  };
  Graphics.prototype.moveTo = function (x, y) { this._path.push(["M", x, y]); return this; };
  Graphics.prototype.lineTo = function (x, y) { this._path.push(["L", x, y]); return this; };
  Graphics.prototype.bezierCurveTo = function (a, b, c, d, e, f) {
    this._path.push(["B", a, b, c, d, e, f]); return this;
  };
  Graphics.prototype.quadraticCurveTo = function (a, b, c, d) {
    this._path.push(["Q", a, b, c, d]); return this;
  };
  Graphics.prototype.arc = function (x, y, r, a0, a1, anticlockwise) {
    this._path.push(["A", x, y, r, a0, a1, !!anticlockwise]); return this;
  };
  Graphics.prototype.closePath = function () { this._path.push(["Z"]); return this; };

  Graphics.prototype._shape = function (path) {
    this._flushPath();
    this._ops.push({
      path: path,
      fill: this._fill ? { color: this._fill.color, alpha: this._fill.alpha } : null,
      line: this._line.width > 0
        ? { width: this._line.width, color: this._line.color, alpha: this._line.alpha, cap: this._line.cap }
        : null
    });
    return this;
  };
  Graphics.prototype.drawRect = function (x, y, w, h) {
    return this._shape([["R", x, y, w, h]]);
  };
  Graphics.prototype.drawRoundedRect = function (x, y, w, h, r) {
    r = Math.min(r || 0, Math.abs(w) / 2, Math.abs(h) / 2);
    return this._shape([["RR", x, y, w, h, r]]);
  };
  Graphics.prototype.drawCircle = function (x, y, r) {
    return this._shape([["C", x, y, r, r]]);
  };
  Graphics.prototype.drawEllipse = function (x, y, rx, ry) {
    return this._shape([["C", x, y, rx, ry]]);
  };
  Graphics.prototype.drawPolygon = function (pts) {
    var path = [];
    for (var i = 0; i + 1 < pts.length; i += 2)
      path.push([i === 0 ? "M" : "L", pts[i], pts[i + 1]]);
    path.push(["Z"]);
    return this._shape(path);
  };

  function tracePath(ctx, path) {
    ctx.beginPath();
    for (var i = 0; i < path.length; i++) {
      var p = path[i];
      switch (p[0]) {
        case "M": ctx.moveTo(p[1], p[2]); break;
        case "L": ctx.lineTo(p[1], p[2]); break;
        case "B": ctx.bezierCurveTo(p[1], p[2], p[3], p[4], p[5], p[6]); break;
        case "Q": ctx.quadraticCurveTo(p[1], p[2], p[3], p[4]); break;
        case "A": ctx.arc(p[1], p[2], p[3], p[4], p[5], p[6]); break;
        case "Z": ctx.closePath(); break;
        case "R": ctx.rect(p[1], p[2], p[3], p[4]); break;
        case "C": ctx.ellipse(p[1], p[2], Math.abs(p[3]), Math.abs(p[4]), 0, 0, Math.PI * 2); break;
        case "RR": {
          var x = p[1], y = p[2], w = p[3], h = p[4], r = p[5];
          ctx.moveTo(x + r, y);
          ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r);
          ctx.lineTo(x + w, y + h - r); ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
          ctx.lineTo(x + r, y + h); ctx.arcTo(x, y + h, x, y + h - r, r);
          ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r);
          ctx.closePath();
          break;
        }
      }
    }
  }

  Graphics.prototype._drawSelf = function (ctx) {
    this._flushPath();
    for (var i = 0; i < this._ops.length; i++) {
      var op = this._ops[i];
      if (!op.fill && !op.line) continue;
      tracePath(ctx, op.path);
      if (op.fill) {
        ctx.fillStyle = colorCss(op.fill.color, op.fill.alpha);
        ctx.fill();
      }
      if (op.line) {
        ctx.strokeStyle = colorCss(op.line.color, op.line.alpha);
        ctx.lineWidth = op.line.width;
        ctx.lineCap = op.line.cap;
        ctx.lineJoin = "round";
        ctx.stroke();
      }
    }
  };

  /* ---------------- Sprite ---------------- */
  function Sprite(texture) {
    DisplayObject.call(this);
    this.texture = texture || Texture.EMPTY;
    this.anchor = new Point(0, 0);
    this.tint = 0xffffff;
    var self = this;
    Object.defineProperty(this, "width", {
      get: function () { return Math.abs(self.scale.x) * (self.texture.width || 1); },
      set: function (v) { self.scale.x = v / (self.texture.width || 1); }
    });
    Object.defineProperty(this, "height", {
      get: function () { return Math.abs(self.scale.y) * (self.texture.height || 1); },
      set: function (v) { self.scale.y = v / (self.texture.height || 1); }
    });
  }
  Sprite.prototype = Object.create(DisplayObject.prototype);
  Sprite.prototype.constructor = Sprite;
  Sprite.prototype._drawSelf = function (ctx) {
    var tex = this.texture;
    if (!tex || !tex.baseTexture.source) return;
    var f = tex.frame;
    var src = tintedSource(tex, this.tint);
    var tinted = src !== tex.baseTexture.source;
    ctx.drawImage(
      src,
      tinted ? 0 : f.x, tinted ? 0 : f.y, f.width, f.height,
      -this.anchor.x * f.width, -this.anchor.y * f.height, f.width, f.height
    );
  };

  /* ---------------- Text ---------------- */
  function Text(text, style) {
    DisplayObject.call(this);
    this.text = text == null ? "" : String(text);
    this.style = style || {};
    this.anchor = new Point(0, 0);
  }
  Text.prototype = Object.create(DisplayObject.prototype);
  Text.prototype.constructor = Text;
  Text.prototype._drawSelf = function (ctx) {
    if (!this.text) return;
    var s = this.style;
    var size = s.fontSize || 16;
    ctx.font = (s.fontWeight || "400") + " " + size + "px " + (s.fontFamily || "sans-serif");
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    var w = ctx.measureText(this.text).width;
    var x = -this.anchor.x * w;
    var y = (0.5 - this.anchor.y) * size;
    if (s.dropShadow) {
      var dist = s.dropShadowDistance == null ? 5 : s.dropShadowDistance;
      var ang = s.dropShadowAngle == null ? Math.PI / 6 : s.dropShadowAngle;
      ctx.shadowColor = colorCss(s.dropShadowColor == null ? 0 : s.dropShadowColor,
        s.dropShadowAlpha == null ? 1 : s.dropShadowAlpha);
      ctx.shadowBlur = s.dropShadowBlur || 0;
      ctx.shadowOffsetX = Math.cos(ang) * dist;
      ctx.shadowOffsetY = Math.sin(ang) * dist;
    }
    if (s.stroke != null && s.strokeThickness) {
      ctx.strokeStyle = colorCss(s.stroke, 1);
      ctx.lineWidth = s.strokeThickness;
      ctx.lineJoin = "round";
      ctx.strokeText(this.text, x, y);
    }
    ctx.fillStyle = colorCss(s.fill == null ? 0x000000 : s.fill, 1);
    ctx.fillText(this.text, x, y);
    ctx.shadowColor = "rgba(0,0,0,0)";
    ctx.shadowBlur = 0; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 0;
  };

  /* ---------------- Renderer / Application ---------------- */
  var RENDERER_TYPE = { UNKNOWN: 0, WEBGL: 1, CANVAS: 2 };

  function Renderer(opts) {
    opts = opts || {};
    this.type = RENDERER_TYPE.CANVAS;
    this.view = opts.view || document.createElement("canvas");
    this._width = opts.width || 800;
    this._height = opts.height || 600;
    this._resolution = opts.resolution || 1;
    this.backgroundColor = opts.backgroundColor == null ? 0x000000 : opts.backgroundColor;
    var self = this;
    Object.defineProperty(this, "resolution", {
      get: function () { return self._resolution; },
      set: function (v) { self._resolution = v || 1; self.resize(self._width, self._height); }
    });
    this.resize(this._width, this._height);
  }
  Renderer.prototype.resize = function (w, h) {
    this._width = w; this._height = h;
    this.view.width = Math.round(w * this._resolution);
    this.view.height = Math.round(h * this._resolution);
  };
  Renderer.prototype.render = function (root, opts) {
    var target = (opts && opts.renderTexture) ? opts.renderTexture.canvas : this.view;
    var ctx = target.getContext("2d");
    var res = (opts && opts.renderTexture) ? 1 : this._resolution;
    ctx.setTransform(res, 0, 0, res, 0, 0);
    ctx.globalAlpha = 1;
    /* Smooth, high-quality resampling: sprites/background are drawn
       from sources larger than their display size, and the backing
       store now runs at devicePixelRatio, so edges stay clean
       instead of blocky on high-DPR phones. */
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = colorCss(this.backgroundColor, 1);
    ctx.fillRect(0, 0, target.width / res, target.height / res);
    if (root) root._render(ctx);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  };
  Renderer.prototype.destroy = function (removeView) {
    if (removeView && this.view.parentNode) this.view.parentNode.removeChild(this.view);
  };
  Renderer.prototype.extract = {
    canvas: function (rt) { return rt.canvas; }
  };

  function RenderTexture(w, h) {
    this.width = w; this.height = h;
    this.canvas = document.createElement("canvas");
    this.canvas.width = w; this.canvas.height = h;
  }
  RenderTexture.prototype.destroy = function () {};
  RenderTexture.create = function (opts) {
    opts = opts || {};
    return new RenderTexture(opts.width || 100, opts.height || 100);
  };

  function Application(opts) {
    opts = opts || {};
    this.renderer = new Renderer(opts);
    this.view = this.renderer.view;
    this.stage = new Container();
    var callbacks = [];
    var last = null;
    var ticker = {
      deltaMS: 16.7,
      add: function (fn) { callbacks.push(fn); }
    };
    this.ticker = ticker;
    var self = this;
    function loop(now) {
      /* Schedule the next frame first, and isolate errors: one bad
         frame must never kill the rAF chain and freeze the game
         mid-air (the v6.0 stuck-cat bug). */
      requestAnimationFrame(loop);
      ticker.deltaMS = last == null ? 16.7 : Math.min(now - last, 100);
      last = now;
      for (var i = 0; i < callbacks.length; i++) {
        try { callbacks[i](); }
        catch (e) { if (window.console) console.error(e); }
      }
      try { self.renderer.render(self.stage); }
      catch (e2) { if (window.console) console.error(e2); }
    }
    requestAnimationFrame(loop);
  }

  window.PIXI = {
    Container: Container,
    Graphics: Graphics,
    Sprite: Sprite,
    Text: Text,
    Texture: Texture,
    Rectangle: Rectangle,
    Application: Application,
    RenderTexture: RenderTexture,
    RENDERER_TYPE: RENDERER_TYPE,
    LINE_CAP: { BUTT: "butt", ROUND: "round", SQUARE: "square" },
    autoDetectRenderer: function (opts) { return new Renderer(opts); }
  };
})();
