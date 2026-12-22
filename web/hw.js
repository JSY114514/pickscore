/* 拾谱 PICKSCORE · v0.47.0 手机 / 电脑硬件探测与并发规划（浏览器端）
   手机最低参考配置：6GB 内存 + 128GB 存储 + 天玑 7025（8 核）。
   浏览器出于隐私通常只给近似值：deviceMemory 会把 6GB 上报成 4GB 档；存储用
   navigator.storage.estimate() 的配额（约总容量 60%）按 ≥20GB 配额判 ≥128GB 档。
   结果：
     · workerThreads：本地音频音高识别（Web Worker 池）线程数
     · parallelJobs：本地队列可并行任务数（手机固定 1，避免发热降频/内存峰值）
*/
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PickScoreHW = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var MIN_PHONE = { ramGB: 6, storageGB: 128, chip: '天玑 7025', cores: 8 };

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function profileFrom(input) {
    input = input || {};
    var rawCores = Number(input.cores);
    var hardwareUnknown = !!input.hardwareUnknown || !(rawCores > 0);
    var cores = Math.max(1, Math.floor(rawCores || 4));
    var mobile = !!input.mobile;
    var deviceMemory = Number(input.deviceMemory) || 0;   // Chrome: 0.25/0.5/1/2/4/8，Safari: 0
    var storageQuotaGB = (typeof input.storageQuotaGB === 'number' && input.storageQuotaGB > 0)
      ? input.storageQuotaGB : null;
    var lowMem = mobile && deviceMemory > 0 && deviceMemory <= 2;
    var lowStorage = mobile && storageQuotaGB !== null && storageQuotaGB < 20; // 大致对应 <64GB 机
    var workers, jobs, tier, tierLabel, reason;

    if (mobile) {
      // 天玑 7025 这类 8 核（2 大核 + 6 小核）留 2 核给界面/音频主线程，其余做 Worker 池
      if (cores >= 8 && !lowMem && !lowStorage) {
        workers = 4; tier = 'standard'; tierLabel = '主流手机（达到 6GB+128GB 档）';
      } else if (cores >= 6 && !lowMem && !lowStorage) {
        workers = 3; tier = 'mid'; tierLabel = '中端手机';
      } else if (cores >= 4 && !lowMem) {
        workers = 2; tier = 'basic'; tierLabel = '入门手机';
      } else {
        workers = 1; tier = 'low'; tierLabel = '低配 / 省电模式';
      }
      jobs = 1; // 手机不让多份本地识别同时抢内存与电池
      reason = cores + ' 核 / ' + (deviceMemory ? '内存上报 ' + deviceMemory + 'GB 档' : '内存未知') +
        (storageQuotaGB !== null ? ' / 可用配额约 ' + Math.round(storageQuotaGB) + 'GB' : '') +
        (lowMem ? ' / 低内存收紧' : '') + (lowStorage ? ' / 低存储收紧' : '');
    } else {
      // 电脑浏览器：主线程留 25% 余量，最多 6 个 Worker；并行任务最多 2
      workers = cores <= 2 ? 1 : clamp(Math.floor(cores * 0.75), 2, 6);
      jobs = (cores >= 8 && (!deviceMemory || deviceMemory >= 4)) ? 2 : 1;
      tier = 'desktop'; tierLabel = '电脑 · ' + cores + ' 线程';
      reason = cores + ' 逻辑线程' + (deviceMemory ? ' / 内存上报 ' + deviceMemory + 'GB' : '') +
        ' → ' + workers + ' 个本地识别线程 / ' + jobs + ' 个并行任务';
    }

    var baselineOk = false;
    if (mobile) {
      // 6GB+128GB+天玑7025(8核) 基线：Chrome 将 6GB 上报为 4GB 档、128GB 配额通常 >20GB
      baselineOk = cores >= MIN_PHONE.cores &&
        (deviceMemory === 0 || deviceMemory >= 4) &&
        (storageQuotaGB === null || storageQuotaGB >= 20);
    }
    reason = hardwareUnknown ? ('未能读取 CPU 核心数，按保守值 4 核规划；可手动选择线程数 / 进程数') : reason;
    return {
      mobile: mobile,
      cores: cores,
      hardwareUnknown: hardwareUnknown,
      deviceMemory: deviceMemory,
      storageQuotaGB: storageQuotaGB,
      storageUsageGB: Number(input.storageUsageGB) || 0,
      dpr: Number(input.dpr) || 1,
      screenW: Number(input.screenW) || 0,
      screenH: Number(input.screenH) || 0,
      model: input.model || '',
      workerThreads: workers,
      parallelJobs: jobs,
      tier: tier,
      tierLabel: tierLabel,
      baselineMet: baselineOk,
      minPhone: MIN_PHONE,
      reason: reason
    };
  }

  function detectSync() {
    var nav = (typeof navigator !== 'undefined') ? navigator : {};
    var ua = nav.userAgent || '';
    var mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ||
      !!(nav.userAgentData && nav.userAgentData.mobile) ||
      (/Macintosh/i.test(ua) && (nav.maxTouchPoints || 0) > 1);
    var hc = Number(nav.hardwareConcurrency);
    var hardwareUnknown = !(hc > 0);
    var cores = hardwareUnknown ? 4 : hc;
    var scr = (typeof screen !== 'undefined') ? screen : { width: 0, height: 0 };
    return profileFrom({
      cores: cores,
      hardwareUnknown: hardwareUnknown,
      mobile: mobile,
      deviceMemory: nav.deviceMemory || 0,
      dpr: (typeof window !== 'undefined' && window.devicePixelRatio) || 1,
      screenW: scr.width || 0,
      screenH: scr.height || 0
    });
  }

  function estimateStorage() {
    if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.estimate) {
      return Promise.resolve(null);
    }
    return navigator.storage.estimate().then(function (est) {
      return {
        quotaGB: (est && est.quota) ? est.quota / (1024 * 1024 * 1024) : null,
        usageGB: (est && est.usage) ? est.usage / (1024 * 1024 * 1024) : 0
      };
    }).catch(function () { return null; });
  }

  function detect() {
    var base = detectSync();
    var pStorage = estimateStorage();
    var pModel = Promise.resolve('');
    if (typeof navigator !== 'undefined' && navigator.userAgentData &&
        navigator.userAgentData.getHighEntropyValues) {
      pModel = navigator.userAgentData.getHighEntropyValues(['model'])
        .then(function (v) { return (v && v.model) || ''; })
        .catch(function () { return ''; });
    }
    return Promise.all([pStorage, pModel]).then(function (arr) {
      var st = arr[0], model = arr[1];
      var ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
      var mobile = base.mobile;
      var deviceMemory = (typeof navigator !== 'undefined' && navigator.deviceMemory) || 0;
      return profileFrom({
        cores: base.cores,
        hardwareUnknown: base.hardwareUnknown,
        mobile: mobile,
        deviceMemory: deviceMemory,
        storageQuotaGB: st ? st.quotaGB : null,
        storageUsageGB: st ? st.usageGB : 0,
        dpr: base.dpr,
        screenW: base.screenW,
        screenH: base.screenH,
        model: model || (/Android[^;]*;\s*([^;)]+)/.exec(ua) || [])[1] || ''
      });
    });
  }

  function describe(p) {
    return p.tierLabel + ' · ' + p.cores + ' 核' +
      (p.model ? ' · ' + p.model : '') +
      (p.hardwareUnknown ? ' · 硬件信息不足' : '') +
      ' · 本地音频 ' + p.workerThreads + ' 线程 / ' + p.parallelJobs + ' 任务' +
      (p.mobile ? ' · ' + (p.baselineMet ? '达到 6GB+128GB / 天玑7025 基线' : '低于推荐基线，已自动降载') : '');
  }

  return {
    MIN_PHONE: MIN_PHONE,
    profileFrom: profileFrom,
    detectSync: detectSync,
    estimateStorage: estimateStorage,
    detect: detect,
    describe: describe
  };
});