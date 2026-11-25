/**
 * Reusable HarmonyOS XComponent -> nsh-ghostty WgpuTerminalRenderer (Maleoon GLES3) bridge.
 *
 * Dynamically resolves the C-ABI GPU surface symbols exported by libnsh_platform_harmonyos.so
 * (which links nsh-ghostty), owns an OH_NativeXComponent surface per mounted <GhosttyTerminal>,
 * votes for 120Hz via OH_NativeXComponent_SetExpectedFrameRateRange, supports custom WGSL
 * post-process shaders (CRT/scanlines/bloom), and renders on a dedicated GPU pthread so the
 * ArkUI main thread spends <0.05ms per frame and EGL context thread affinity stays intact.
 */

#include <ace/xcomponent/native_interface_xcomponent.h>
#include <dlfcn.h>
#include <hilog/log.h>
#include <napi/native_api.h>
#include <native_window/external_window.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#undef LOG_DOMAIN
#undef LOG_TAG
#define LOG_DOMAIN 0x3200
#define LOG_TAG "NSH_GHOSTTY_GPU"

#define MAX_SURFACES 16
#define MAX_SURFACE_ID 128
#define MAX_WGSL_LEN (64 * 1024)

typedef bool (*fn_register_backend_t)(const uint8_t *name_ptr, size_t name_len);
typedef uint64_t (*fn_surface_revision_t)(uint64_t session_id);
typedef void *(*fn_wgpu_create_t)(void *native_window, uint32_t width_px, uint32_t height_px, float scale);
typedef void (*fn_wgpu_resize_t)(void *handle, uint32_t width_px, uint32_t height_px, float scale);
typedef int32_t (*fn_wgpu_render_session_t)(void *handle, uint64_t session_id);
typedef int32_t (*fn_wgpu_render_session_force_t)(void *handle, uint64_t session_id);
typedef int32_t (*fn_wgpu_set_post_process_t)(void *handle, const uint8_t *wgsl_ptr, size_t wgsl_len);
typedef void (*fn_wgpu_destroy_t)(void *handle);
typedef size_t (*fn_wgpu_last_error_t)(uint8_t *out_buf, size_t cap);
typedef size_t (*fn_wgpu_surface_info_t)(const void *handle, uint8_t *out_buf, size_t cap);

static fn_register_backend_t g_register_backend = NULL;
static fn_surface_revision_t g_surface_revision = NULL;
static fn_wgpu_create_t g_wgpu_create = NULL;
static fn_wgpu_resize_t g_wgpu_resize = NULL;
static fn_wgpu_render_session_t g_wgpu_render_session = NULL;
static fn_wgpu_render_session_force_t g_wgpu_render_session_force = NULL;
static fn_wgpu_set_post_process_t g_wgpu_set_post_process = NULL;
static fn_wgpu_destroy_t g_wgpu_destroy = NULL;
static fn_wgpu_last_error_t g_wgpu_last_error = NULL;
static fn_wgpu_surface_info_t g_wgpu_surface_info = NULL;
static bool g_symbols_resolved = false;

static bool resolve_ghostty_symbols(void) {
    if (g_symbols_resolved) {
        return g_wgpu_create != NULL && g_wgpu_render_session != NULL;
    }
    // ArkTS N-API loads libnsh_platform_harmonyos.so with RTLD_LOCAL, so open by soname first.
    void *lib = dlopen("libnsh_platform_harmonyos.so", RTLD_NOW | RTLD_NOLOAD);
    if (!lib) {
        lib = dlopen("libnsh_platform_harmonyos.so", RTLD_NOW);
    }
    void *scope = lib ? lib : RTLD_DEFAULT;

    g_register_backend = (fn_register_backend_t)dlsym(scope, "nsh_ghostty_surface_register_backend");
    g_surface_revision = (fn_surface_revision_t)dlsym(scope, "nsh_ghostty_surface_revision");
    g_wgpu_create = (fn_wgpu_create_t)dlsym(scope, "nsh_ghostty_wgpu_ohos_create");
    g_wgpu_resize = (fn_wgpu_resize_t)dlsym(scope, "nsh_ghostty_wgpu_ohos_resize");
    g_wgpu_render_session = (fn_wgpu_render_session_t)dlsym(scope, "nsh_ghostty_wgpu_ohos_render_session");
    g_wgpu_render_session_force =
        (fn_wgpu_render_session_force_t)dlsym(scope, "nsh_ghostty_wgpu_ohos_render_session_force");
    g_wgpu_set_post_process =
        (fn_wgpu_set_post_process_t)dlsym(scope, "nsh_ghostty_wgpu_ohos_set_post_process");
    g_wgpu_destroy = (fn_wgpu_destroy_t)dlsym(scope, "nsh_ghostty_wgpu_ohos_destroy");
    g_wgpu_last_error = (fn_wgpu_last_error_t)dlsym(scope, "nsh_ghostty_wgpu_ohos_last_error");
    g_wgpu_surface_info = (fn_wgpu_surface_info_t)dlsym(scope, "nsh_ghostty_wgpu_ohos_surface_info");

    g_symbols_resolved = (g_register_backend != NULL && g_wgpu_create != NULL &&
                          g_wgpu_resize != NULL && g_wgpu_render_session != NULL &&
                          g_wgpu_destroy != NULL && g_surface_revision != NULL);

    OH_LOG_INFO(LOG_APP,
                "resolve_ghostty_symbols ok=%{public}d lib=%{public}p create=%{public}p render=%{public}p post=%{public}p",
                g_symbols_resolved ? 1 : 0, lib, (void *)g_wgpu_create, (void *)g_wgpu_render_session,
                (void *)g_wgpu_set_post_process);
    return g_symbols_resolved;
}

static double monotonic_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec / 1e6;
}

typedef struct {
    bool in_use;
    char id[MAX_SURFACE_ID];
    pthread_mutex_t mu;
    pthread_cond_t cv;

    void *native_window;
    uint32_t width_px;
    uint32_t height_px;
    float scale;
    uint64_t session_id;
    uint64_t requested_rev;

    bool dirty_resize;
    bool dirty_post_process;
    char *post_process_wgsl;
    size_t post_process_len;

    bool closing;
    bool thread_running;
    pthread_t thread;

    bool renderer_ready;
    bool create_failed;
    uint64_t frames_presented;
    int32_t last_draws;
    double total_gpu_ms;
    double max_gpu_ms;
} SurfaceSlot;

static pthread_mutex_t g_table_mu = PTHREAD_MUTEX_INITIALIZER;
static SurfaceSlot g_slots[MAX_SURFACES];

static SurfaceSlot *find_or_create_slot(const char *id) {
    pthread_mutex_lock(&g_table_mu);
    SurfaceSlot *free_slot = NULL;
    for (int i = 0; i < MAX_SURFACES; i++) {
        if (g_slots[i].in_use && strcmp(g_slots[i].id, id) == 0) {
            pthread_mutex_unlock(&g_table_mu);
            return &g_slots[i];
        }
        if (!g_slots[i].in_use && free_slot == NULL) {
            free_slot = &g_slots[i];
        }
    }
    if (free_slot != NULL) {
        memset(free_slot, 0, sizeof(*free_slot));
        free_slot->in_use = true;
        strncpy(free_slot->id, id, MAX_SURFACE_ID - 1);
        free_slot->scale = 1.9f;
        pthread_mutex_init(&free_slot->mu, NULL);
        pthread_cond_init(&free_slot->cv, NULL);
    }
    pthread_mutex_unlock(&g_table_mu);
    return free_slot;
}

static SurfaceSlot *find_slot(const char *id) {
    pthread_mutex_lock(&g_table_mu);
    for (int i = 0; i < MAX_SURFACES; i++) {
        if (g_slots[i].in_use && strcmp(g_slots[i].id, id) == 0) {
            pthread_mutex_unlock(&g_table_mu);
            return &g_slots[i];
        }
    }
    pthread_mutex_unlock(&g_table_mu);
    return NULL;
}

static void *render_thread_main(void *arg) {
    SurfaceSlot *slot = (SurfaceSlot *)arg;

    pthread_mutex_lock(&slot->mu);
    void *window = slot->native_window;
    uint32_t w = slot->width_px > 0 ? slot->width_px : 1;
    uint32_t h = slot->height_px > 0 ? slot->height_px : 1;
    float scale = slot->scale > 0.1f ? slot->scale : 1.0f;
    slot->dirty_resize = false;
    pthread_mutex_unlock(&slot->mu);

    void *handle = NULL;
    if (resolve_ghostty_symbols() && window != NULL) {
        double t0 = monotonic_ms();
        handle = g_wgpu_create(window, w, h, scale);
        double dt = monotonic_ms() - t0;
        char info_buf[256] = {0};
        if (handle != NULL && g_wgpu_surface_info != NULL) {
            g_wgpu_surface_info(handle, (uint8_t *)info_buf, sizeof(info_buf));
        } else if (handle == NULL && g_wgpu_last_error != NULL) {
            g_wgpu_last_error((uint8_t *)info_buf, sizeof(info_buf));
        }
        OH_LOG_INFO(LOG_APP,
                    "[NSH_GHOSTTY_GPU_SURFACE] id=%{public}s create handle=%{public}p size=%{public}ux%{public}u scale=%{public}.2f initMs=%{public}.2f info=%{public}s",
                    slot->id, handle, w, h, scale, dt, info_buf);
    }

    pthread_mutex_lock(&slot->mu);
    slot->renderer_ready = (handle != NULL);
    slot->create_failed = (handle == NULL);
    uint64_t last_rendered_rev = 0;

    while (!slot->closing) {
        bool do_resize = slot->dirty_resize;
        bool do_post = slot->dirty_post_process;
        uint32_t cur_w = slot->width_px > 0 ? slot->width_px : 1;
        uint32_t cur_h = slot->height_px > 0 ? slot->height_px : 1;
        float cur_scale = slot->scale > 0.1f ? slot->scale : 1.0f;
        uint64_t cur_session = slot->session_id;
        char *post_copy = NULL;
        size_t post_len = 0;

        slot->dirty_resize = false;
        if (do_post) {
            slot->dirty_post_process = false;
            post_len = slot->post_process_len;
            if (slot->post_process_wgsl != NULL && post_len > 0) {
                post_copy = (char *)malloc(post_len + 1);
                if (post_copy != NULL) {
                    memcpy(post_copy, slot->post_process_wgsl, post_len);
                    post_copy[post_len] = '\0';
                }
            }
        }

        uint64_t live_rev = (cur_session != 0 && g_surface_revision != NULL)
                                ? g_surface_revision(cur_session)
                                : 0;
        bool force_redraw = do_resize || do_post;
        bool need_render = (handle != NULL && cur_session != 0 && live_rev != 0 &&
                            (live_rev != last_rendered_rev || force_redraw));

        if (!do_resize && !do_post && !need_render) {
            pthread_cond_wait(&slot->cv, &slot->mu);
            continue;
        }
        pthread_mutex_unlock(&slot->mu);

        if (handle != NULL && do_resize) {
            g_wgpu_resize(handle, cur_w, cur_h, cur_scale);
            last_rendered_rev = 0;
        }

        if (handle != NULL && do_post && g_wgpu_set_post_process != NULL) {
            int32_t rc = g_wgpu_set_post_process(handle, (const uint8_t *)post_copy, post_len);
            if (rc != 0) {
                char err_buf[256] = {0};
                if (g_wgpu_last_error != NULL) {
                    g_wgpu_last_error((uint8_t *)err_buf, sizeof(err_buf));
                }
                OH_LOG_ERROR(LOG_APP,
                             "[NSH_GHOSTTY_GPU_SURFACE] id=%{public}s set_post_process failed rc=%{public}d err=%{public}s",
                             slot->id, rc, err_buf);
            } else {
                OH_LOG_INFO(LOG_APP,
                            "[NSH_GHOSTTY_GPU_SURFACE] id=%{public}s set_post_process active=%{public}d len=%{public}zu",
                            slot->id, post_len > 0 ? 1 : 0, post_len);
                last_rendered_rev = 0;
            }
        }
        if (post_copy != NULL) {
            free(post_copy);
        }

        if (handle != NULL && cur_session != 0) {
            double t0 = monotonic_ms();
            int32_t draws = (force_redraw && g_wgpu_render_session_force != NULL)
                                ? g_wgpu_render_session_force(handle, cur_session)
                                : g_wgpu_render_session(handle, cur_session);
            double dt = monotonic_ms() - t0;
            if (draws > 0) {
                last_rendered_rev = live_rev;
                pthread_mutex_lock(&slot->mu);
                slot->frames_presented += 1;
                slot->last_draws = draws;
                slot->total_gpu_ms += dt;
                if (dt > slot->max_gpu_ms) {
                    slot->max_gpu_ms = dt;
                }
                if (slot->frames_presented == 1 || slot->frames_presented % 60 == 0) {
                    double avg = slot->total_gpu_ms / (double)slot->frames_presented;
                    OH_LOG_INFO(LOG_APP,
                                "[NSH_GHOSTTY_GPU_SURFACE] id=%{public}s frame=%{public}llu draws=%{public}d gpuMs=%{public}.3f avgMs=%{public}.3f maxMs=%{public}.3f",
                                slot->id, (unsigned long long)slot->frames_presented, draws, dt, avg, slot->max_gpu_ms);
                }
                pthread_mutex_unlock(&slot->mu);
            } else if (draws < 0) {
                char err_buf[256] = {0};
                if (g_wgpu_last_error != NULL) {
                    g_wgpu_last_error((uint8_t *)err_buf, sizeof(err_buf));
                }
                OH_LOG_ERROR(LOG_APP,
                             "[NSH_GHOSTTY_GPU_SURFACE] id=%{public}s render_session failed sid=%{public}llu err=%{public}s",
                             slot->id, (unsigned long long)cur_session, err_buf);
            }
        }

        pthread_mutex_lock(&slot->mu);
    }
    slot->renderer_ready = false;
    pthread_mutex_unlock(&slot->mu);

    if (handle != NULL && g_wgpu_destroy != NULL) {
        g_wgpu_destroy(handle);
    }
    if (window != NULL) {
        OH_NativeWindow_NativeObjectUnreference(window);
    }
    OH_LOG_INFO(LOG_APP, "[NSH_GHOSTTY_GPU_SURFACE] id=%{public}s destroyed cleanly", slot->id);
    return NULL;
}

static void get_xcomponent_id(OH_NativeXComponent *component, char *buf, size_t cap) {
    uint64_t len = (uint64_t)(cap - 1);
    buf[0] = '\0';
    if (OH_NativeXComponent_GetXComponentId(component, buf, &len) == OH_NATIVEXCOMPONENT_RESULT_SUCCESS) {
        if (len < cap) {
            buf[len] = '\0';
        } else {
            buf[cap - 1] = '\0';
        }
    }
}

static void on_surface_created(OH_NativeXComponent *component, void *window) {
    char id[MAX_SURFACE_ID];
    get_xcomponent_id(component, id, sizeof(id));
    if (id[0] == '\0' || window == NULL) {
        return;
    }

    uint64_t w = 1, h = 1;
    OH_NativeXComponent_GetXComponentSize(component, window, &w, &h);

    // Vote for 120Hz directly on the XComponent surface.
    OH_NativeXComponent_ExpectedRateRange rate = {120, 120, 120};
    int32_t rate_ret = OH_NativeXComponent_SetExpectedFrameRateRange(component, &rate);
    OH_LOG_INFO(LOG_APP,
                "[NSH_GHOSTTY_GPU_SURFACE] OnSurfaceCreated id=%{public}s size=%{public}llux%{public}llu rate120_ret=%{public}d",
                id, (unsigned long long)w, (unsigned long long)h, rate_ret);

    SurfaceSlot *slot = find_or_create_slot(id);
    if (!slot) {
        return;
    }

    OH_NativeWindow_NativeObjectReference(window);

    pthread_mutex_lock(&slot->mu);
    slot->native_window = window;
    slot->width_px = (uint32_t)(w > 0 ? w : 1);
    slot->height_px = (uint32_t)(h > 0 ? h : 1);
    slot->dirty_resize = false;
    slot->dirty_post_process = (slot->post_process_len > 0);
    slot->closing = false;
    slot->create_failed = false;
    slot->frames_presented = 0;
    slot->total_gpu_ms = 0.0;
    slot->max_gpu_ms = 0.0;
    if (pthread_create(&slot->thread, NULL, render_thread_main, slot) == 0) {
        slot->thread_running = true;
    } else {
        OH_NativeWindow_NativeObjectUnreference(window);
        slot->native_window = NULL;
        slot->create_failed = true;
    }
    pthread_mutex_unlock(&slot->mu);
}

static void on_surface_changed(OH_NativeXComponent *component, void *window) {
    char id[MAX_SURFACE_ID];
    get_xcomponent_id(component, id, sizeof(id));
    SurfaceSlot *slot = find_slot(id);
    if (!slot || window == NULL) {
        return;
    }
    uint64_t w = 1, h = 1;
    OH_NativeXComponent_GetXComponentSize(component, window, &w, &h);

    pthread_mutex_lock(&slot->mu);
    slot->width_px = (uint32_t)(w > 0 ? w : 1);
    slot->height_px = (uint32_t)(h > 0 ? h : 1);
    slot->dirty_resize = true;
    pthread_cond_signal(&slot->cv);
    pthread_mutex_unlock(&slot->mu);
}

static void on_surface_destroyed(OH_NativeXComponent *component, void *window) {
    (void)window;
    char id[MAX_SURFACE_ID];
    get_xcomponent_id(component, id, sizeof(id));
    SurfaceSlot *slot = find_slot(id);
    if (!slot) {
        return;
    }

    pthread_mutex_lock(&slot->mu);
    bool running = slot->thread_running;
    pthread_t th = slot->thread;
    slot->closing = true;
    slot->thread_running = false;
    pthread_cond_signal(&slot->cv);
    pthread_mutex_unlock(&slot->mu);

    if (running) {
        pthread_join(th, NULL);
    }

    pthread_mutex_lock(&slot->mu);
    slot->native_window = NULL;
    pthread_mutex_unlock(&slot->mu);
}

static void on_dispatch_touch(OH_NativeXComponent *component, void *window) {
    (void)component;
    (void)window;
}

static OH_NativeXComponent_Callback g_xc_callbacks = {
    .OnSurfaceCreated = on_surface_created,
    .OnSurfaceChanged = on_surface_changed,
    .OnSurfaceDestroyed = on_surface_destroyed,
    .DispatchTouchEvent = on_dispatch_touch,
};

static napi_value napi_register_backend(napi_env env, napi_callback_info info) {
    (void)info;
    bool ok = false;
    if (resolve_ghostty_symbols() && g_register_backend != NULL) {
        static const char kBackend[] = "harmony-xcomponent-wgpu";
        ok = g_register_backend((const uint8_t *)kBackend, sizeof(kBackend) - 1);
        OH_LOG_INFO(LOG_APP, "[NSH_GHOSTTY_GPU_SURFACE] register_backend(harmony-xcomponent-wgpu) => %{public}d", ok ? 1 : 0);
    }
    napi_value result = NULL;
    napi_get_boolean(env, ok, &result);
    return result;
}

static napi_value napi_sync_surface(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    if (argc < 4) {
        return NULL;
    }

    char id[MAX_SURFACE_ID];
    size_t id_len = 0;
    if (napi_get_value_string_utf8(env, argv[0], id, sizeof(id), &id_len) != napi_ok || id_len == 0) {
        return NULL;
    }

    double session_d = 0.0;
    double rev_d = 0.0;
    double scale_d = 1.9;
    napi_get_value_double(env, argv[1], &session_d);
    napi_get_value_double(env, argv[2], &rev_d);
    napi_get_value_double(env, argv[3], &scale_d);

    SurfaceSlot *slot = find_or_create_slot(id);
    if (!slot) {
        return NULL;
    }

    pthread_mutex_lock(&slot->mu);
    slot->session_id = session_d > 0.0 ? (uint64_t)session_d : 0;
    slot->requested_rev = rev_d > 0.0 ? (uint64_t)rev_d : 0;
    if (scale_d >= 0.5 && scale_d <= 4.0) {
        float new_scale = (float)scale_d;
        if (new_scale != slot->scale) {
            slot->scale = new_scale;
            slot->dirty_resize = true;
        }
    }
    pthread_cond_signal(&slot->cv);
    pthread_mutex_unlock(&slot->mu);
    return NULL;
}

static napi_value napi_set_post_process(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    if (argc < 2) {
        return NULL;
    }

    char id[MAX_SURFACE_ID];
    size_t id_len = 0;
    if (napi_get_value_string_utf8(env, argv[0], id, sizeof(id), &id_len) != napi_ok || id_len == 0) {
        return NULL;
    }

    SurfaceSlot *slot = find_or_create_slot(id);
    if (!slot) {
        return NULL;
    }

    napi_valuetype vtype = napi_undefined;
    napi_typeof(env, argv[1], &vtype);

    char *wgsl = NULL;
    size_t wgsl_len = 0;
    if (vtype == napi_string) {
        size_t need = 0;
        if (napi_get_value_string_utf8(env, argv[1], NULL, 0, &need) == napi_ok &&
            need > 0 && need <= MAX_WGSL_LEN) {
            wgsl = (char *)malloc(need + 1);
            if (wgsl != NULL) {
                if (napi_get_value_string_utf8(env, argv[1], wgsl, need + 1, &wgsl_len) != napi_ok) {
                    free(wgsl);
                    wgsl = NULL;
                    wgsl_len = 0;
                }
            }
        }
    }

    pthread_mutex_lock(&slot->mu);
    if (slot->post_process_wgsl != NULL) {
        free(slot->post_process_wgsl);
    }
    slot->post_process_wgsl = wgsl;
    slot->post_process_len = wgsl_len;
    slot->dirty_post_process = true;
    pthread_cond_signal(&slot->cv);
    pthread_mutex_unlock(&slot->mu);
    return NULL;
}

static napi_value napi_dispose_surface(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    if (argc < 1) {
        return NULL;
    }
    char id[MAX_SURFACE_ID];
    size_t id_len = 0;
    if (napi_get_value_string_utf8(env, argv[0], id, sizeof(id), &id_len) != napi_ok || id_len == 0) {
        return NULL;
    }
    SurfaceSlot *slot = find_slot(id);
    if (slot) {
        pthread_mutex_lock(&slot->mu);
        slot->session_id = 0;
        if (slot->post_process_wgsl != NULL) {
            free(slot->post_process_wgsl);
            slot->post_process_wgsl = NULL;
            slot->post_process_len = 0;
        }
        pthread_mutex_unlock(&slot->mu);
    }
    return NULL;
}

static napi_value napi_get_stats(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);

    napi_value obj = NULL;
    napi_create_object(env, &obj);

    bool ready = false;
    bool failed = false;
    uint64_t frames = 0;
    int32_t draws = 0;
    double avg_ms = 0.0;
    double max_ms = 0.0;

    if (argc >= 1) {
        char id[MAX_SURFACE_ID];
        size_t id_len = 0;
        if (napi_get_value_string_utf8(env, argv[0], id, sizeof(id), &id_len) == napi_ok && id_len > 0) {
            SurfaceSlot *slot = find_slot(id);
            if (slot) {
                pthread_mutex_lock(&slot->mu);
                ready = slot->renderer_ready;
                failed = slot->create_failed;
                frames = slot->frames_presented;
                draws = slot->last_draws;
                avg_ms = frames > 0 ? (slot->total_gpu_ms / (double)frames) : 0.0;
                max_ms = slot->max_gpu_ms;
                pthread_mutex_unlock(&slot->mu);
            }
        }
    }

    napi_value v = NULL;
    napi_get_boolean(env, ready, &v);
    napi_set_named_property(env, obj, "ready", v);
    napi_get_boolean(env, failed, &v);
    napi_set_named_property(env, obj, "failed", v);
    napi_create_double(env, (double)frames, &v);
    napi_set_named_property(env, obj, "framesPresented", v);
    napi_create_int32(env, draws, &v);
    napi_set_named_property(env, obj, "lastDraws", v);
    napi_create_double(env, avg_ms, &v);
    napi_set_named_property(env, obj, "avgGpuMs", v);
    napi_create_double(env, max_ms, &v);
    napi_set_named_property(env, obj, "maxGpuMs", v);
    return obj;
}

static napi_value init_module(napi_env env, napi_value exports) {
    napi_property_descriptor desc[] = {
        {"registerBackend", NULL, napi_register_backend, NULL, NULL, NULL, napi_default, NULL},
        {"syncSurface", NULL, napi_sync_surface, NULL, NULL, NULL, napi_default, NULL},
        {"setPostProcess", NULL, napi_set_post_process, NULL, NULL, NULL, napi_default, NULL},
        {"disposeSurface", NULL, napi_dispose_surface, NULL, NULL, NULL, napi_default, NULL},
        {"getStats", NULL, napi_get_stats, NULL, NULL, NULL, napi_default, NULL},
    };
    napi_define_properties(env, exports, sizeof(desc) / sizeof(desc[0]), desc);

    napi_value export_instance = NULL;
    if (napi_get_named_property(env, exports, OH_NATIVE_XCOMPONENT_OBJ, &export_instance) == napi_ok &&
        export_instance != NULL) {
        OH_NativeXComponent *native_xc = NULL;
        if (napi_unwrap(env, export_instance, (void **)&native_xc) == napi_ok && native_xc != NULL) {
            OH_NativeXComponent_RegisterCallback(native_xc, &g_xc_callbacks);
        }
    }
    return exports;
}

static napi_module g_module = {
    .nm_version = 1,
    .nm_flags = 0,
    .nm_filename = NULL,
    .nm_register_func = init_module,
    .nm_modname = "nsh_ghostty_ohos_surface",
    .nm_priv = NULL,
    .reserved = {0},
};

__attribute__((constructor)) static void register_ghostty_ohos_surface_module(void) {
    napi_module_register(&g_module);
}
