<template>
  <k-layout>
    <template #header>微博登录管理</template>

    <k-card :title="'当前状态'">
      <div class="status-bar">
        <span v-if="status.loggedIn" class="status-text status-ok">
          已登录
          <span v-if="status.nickname">（{{ status.nickname }}）</span>
          <span class="status-source">· {{ sourceLabel }}</span>
        </span>
        <span v-else class="status-text status-off">未登录（使用访客模式）</span>
        <button
          v-if="status.loggedIn"
          class="k-button"
          @click="handleLogout"
        >登出</button>
      </div>
    </k-card>

    <k-card>
      <div class="tab-header">
        <button
          class="tab-btn"
          :class="{ active: activeTab === 'qrcode' }"
          @click="activeTab = 'qrcode'"
        >扫码登录</button>
        <button
          class="tab-btn"
          :class="{ active: activeTab === 'cookie' }"
          @click="activeTab = 'cookie'"
        >手动 Cookie</button>
      </div>

      <!-- QR Code Tab -->
      <div v-if="activeTab === 'qrcode'" class="tab-body">
        <div class="qr-section">
          <div v-if="!qrImageUrl" class="qr-placeholder">
            <button class="k-button primary" @click="fetchQRCode" :disabled="qrLoading">
              {{ qrLoading ? '获取中...' : '获取二维码' }}
            </button>
          </div>
          <div v-else class="qr-display">
            <img :src="qrImageUrl" alt="微博登录二维码" class="qr-image" />
            <div class="qr-status">
              <span v-if="qrStatus === 'pending'" class="qr-hint">请使用微博 App 扫描二维码</span>
              <span v-else-if="qrStatus === 'scanned'" class="qr-hint scanned">已扫描，请在手机上确认</span>
              <span v-else-if="qrStatus === 'success'" class="qr-hint success">登录成功</span>
              <span v-else-if="qrStatus === 'expired'" class="qr-hint expired">
                二维码已过期
                <button class="k-button" @click="fetchQRCode">刷新</button>
              </span>
              <span v-else-if="qrStatus === 'error'" class="qr-hint expired">
                出错了，请重试
                <button class="k-button" @click="fetchQRCode">重试</button>
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- Manual Cookie Tab -->
      <div v-if="activeTab === 'cookie'" class="tab-body">
        <div class="cookie-section">
          <p class="cookie-guide">
            1. 在浏览器中打开 <a href="https://weibo.com" target="_blank">weibo.com</a> 并登录<br>
            2. 按 F12 打开开发者工具 → Network 面板<br>
            3. 刷新页面，点击任意请求，复制请求头中的 Cookie 值<br>
            4. 粘贴到下方输入框并保存
          </p>
          <textarea
            v-model="manualCookie"
            class="cookie-input"
            rows="5"
            placeholder="在此粘贴 Cookie 内容..."
          ></textarea>
          <div class="cookie-actions">
            <button
              class="k-button primary"
              @click="handleSetCookie"
              :disabled="!manualCookie.trim() || cookieSaving"
            >{{ cookieSaving ? '保存中...' : '保存 Cookie' }}</button>
            <span v-if="cookieMsg" :class="['cookie-msg', cookieMsgType]">{{ cookieMsg }}</span>
          </div>
        </div>
      </div>
    </k-card>
  </k-layout>
</template>

<script lang="ts" setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { send } from '@koishijs/client'

const activeTab = ref<'qrcode' | 'cookie'>('qrcode')

const status = ref<{
  loggedIn: boolean
  nickname?: string
  source: string
}>({ loggedIn: false, source: 'none' })

const sourceLabel = computed(() => {
  const map: Record<string, string> = {
    qrcode: '扫码登录',
    manual: '手动 Cookie',
    config: '配置项',
    visitor: '访客',
  }
  return map[status.value.source] || status.value.source
})

const qrImageUrl = ref('')
const qrStatus = ref<'pending' | 'scanned' | 'success' | 'expired' | 'error'>('pending')
const qrLoading = ref(false)
let qrid = ''
let pollTimer: ReturnType<typeof setInterval> | null = null

const manualCookie = ref('')
const cookieSaving = ref(false)
const cookieMsg = ref('')
const cookieMsgType = ref<'success' | 'error'>('success')

async function refreshStatus() {
  try {
    const res = await send('weibo/status')
    status.value = res
  } catch {}
}

async function fetchQRCode() {
  qrLoading.value = true
  qrStatus.value = 'pending'
  qrImageUrl.value = ''
  stopPolling()

  try {
    const res = await send('weibo/qrcode')
    qrid = res.qrid
    qrImageUrl.value = res.imageUrl
    qrStatus.value = 'pending'
    startPolling()
  } catch {
    qrStatus.value = 'error'
  } finally {
    qrLoading.value = false
  }
}

function startPolling() {
  stopPolling()
  let attempts = 0
  pollTimer = setInterval(async () => {
    attempts++
    if (attempts > 90) {
      qrStatus.value = 'expired'
      stopPolling()
      return
    }
    try {
      const res = await send('weibo/qrcode-poll', qrid)
      if (res.status === 'scanned') {
        qrStatus.value = 'scanned'
      } else if (res.status === 'success') {
        qrStatus.value = 'success'
        stopPolling()
        await refreshStatus()
      } else if (res.status === 'expired') {
        qrStatus.value = 'expired'
        stopPolling()
      } else if (res.status === 'error') {
        qrStatus.value = 'error'
        stopPolling()
      }
    } catch {
      qrStatus.value = 'error'
      stopPolling()
    }
  }, 2000)
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

async function handleSetCookie() {
  cookieSaving.value = true
  cookieMsg.value = ''
  try {
    const res = await send('weibo/set-cookie', manualCookie.value.trim())
    cookieMsg.value = res.message || '保存成功'
    cookieMsgType.value = res.success ? 'success' : 'error'
    if (res.success) {
      manualCookie.value = ''
      await refreshStatus()
    }
  } catch {
    cookieMsg.value = '保存失败，请检查网络'
    cookieMsgType.value = 'error'
  } finally {
    cookieSaving.value = false
  }
}

async function handleLogout() {
  try {
    await send('weibo/logout')
    await refreshStatus()
  } catch {}
}

onMounted(() => {
  refreshStatus()
})

onUnmounted(() => {
  stopPolling()
})
</script>

<style scoped>
.status-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.status-text {
  font-size: 14px;
}

.status-ok {
  color: var(--k-color-success, #67c23a);
}

.status-off {
  color: var(--k-color-warning, #e6a23c);
}

.status-source {
  color: var(--k-color-text-light, #909399);
  font-size: 12px;
}

.tab-header {
  display: flex;
  gap: 0;
  border-bottom: 1px solid var(--k-color-border, #dcdfe6);
  margin-bottom: 16px;
}

.tab-btn {
  padding: 8px 20px;
  background: none;
  border: none;
  border-bottom: 2px solid transparent;
  cursor: pointer;
  font-size: 14px;
  color: var(--k-color-text-light, #909399);
  transition: all 0.2s;
}

.tab-btn.active {
  color: var(--k-color-primary, #409eff);
  border-bottom-color: var(--k-color-primary, #409eff);
}

.tab-btn:hover {
  color: var(--k-color-primary, #409eff);
}

.tab-body {
  padding: 8px 0;
}

.qr-section {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-height: 240px;
  justify-content: center;
}

.qr-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 200px;
}

.qr-display {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.qr-image {
  width: 200px;
  height: 200px;
  border: 1px solid var(--k-color-border, #dcdfe6);
  border-radius: 4px;
}

.qr-status {
  text-align: center;
}

.qr-hint {
  font-size: 14px;
  color: var(--k-color-text-light, #909399);
}

.qr-hint.scanned {
  color: var(--k-color-primary, #409eff);
}

.qr-hint.success {
  color: var(--k-color-success, #67c23a);
}

.qr-hint.expired {
  color: var(--k-color-danger, #f56c6c);
  display: flex;
  align-items: center;
  gap: 8px;
}

.cookie-guide {
  font-size: 13px;
  color: var(--k-color-text-light, #909399);
  line-height: 1.8;
  margin-bottom: 12px;
}

.cookie-guide a {
  color: var(--k-color-primary, #409eff);
}

.cookie-input {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--k-color-border, #dcdfe6);
  border-radius: 4px;
  font-family: monospace;
  font-size: 12px;
  resize: vertical;
  background: var(--k-color-input, #fff);
  color: var(--k-color-text, #303133);
  box-sizing: border-box;
}

.cookie-input:focus {
  outline: none;
  border-color: var(--k-color-primary, #409eff);
}

.cookie-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
}

.cookie-msg {
  font-size: 13px;
}

.cookie-msg.success {
  color: var(--k-color-success, #67c23a);
}

.cookie-msg.error {
  color: var(--k-color-danger, #f56c6c);
}

.k-button {
  padding: 6px 16px;
  border: 1px solid var(--k-color-border, #dcdfe6);
  border-radius: 4px;
  background: var(--k-color-input, #fff);
  color: var(--k-color-text, #303133);
  cursor: pointer;
  font-size: 13px;
  transition: all 0.2s;
}

.k-button:hover {
  border-color: var(--k-color-primary, #409eff);
  color: var(--k-color-primary, #409eff);
}

.k-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.k-button.primary {
  background: var(--k-color-primary, #409eff);
  border-color: var(--k-color-primary, #409eff);
  color: #fff;
}

.k-button.primary:hover {
  opacity: 0.85;
}

.k-button.primary:disabled {
  opacity: 0.5;
}
</style>
