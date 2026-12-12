import { apiFetch, appPath } from './platform.js'
import React, { useEffect, useState, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Routes, Route, NavLink, Navigate, useLocation } from 'react-router-dom'
import { LayoutDashboard, KeyRound, MessageSquarePlus, Library, Layers, Inbox, FolderOpen, Package, Upload, FileCheck, ClipboardList, FileBarChart2, ChevronDown, ScanSearch, SlidersHorizontal, Sparkles, ListChecks, ShieldCheck, FileText, Bot, FilePlus2, FlaskConical , GitBranch, BookOpen } from 'lucide-react'
import AoNew from './pages/AoNew.jsx'
import AoTasks, { AoTaskDetail, AoRegression } from './pages/AoTasks.jsx'
import PlanetQr from './pages/PlanetQr.jsx'
import Tasks, { TaskSubmit } from './pages/Tasks.jsx'
import TaskDetail from './pages/TaskDetail.jsx'
import Libs from './pages/Libs.jsx'
import { KwSubmit, KwTasks, KwLegacyDetail } from './pages/KwWorkspace.jsx'
import KwSingleDetail from './pages/KwSingleDetail.jsx'
import KwBatchDetail from './pages/KwBatchDetail.jsx'
import XjSubmit from './pages/XjSubmit.jsx'
import XjReports from './pages/XjReports.jsx'
import SyNew from './pages/SyNew.jsx'
import SyTasks, { SyTaskDetail } from './pages/SyTasks.jsx'
import ZjNew from './pages/ZjNew.jsx'
import ZjIssues from './pages/ZjIssues.jsx'
import ZjTasks, { ZjTaskDetail } from './pages/ZjTasks.jsx'
import XsNew from './pages/XsNew.jsx'
import XsTasks, { XsTaskDetail } from './pages/XsTasks.jsx'
import GdNew from './pages/GdNew.jsx'
import GdOrders from './pages/GdOrders.jsx'
const GdAnalytics = lazy(() => import('./pages/GdAnalytics.jsx'))
const Feedback = lazy(() => import('./pages/Feedback.jsx'))
import DemoNew from './pages/DemoNew.jsx'
import DemoTasks, { DemoTaskDetail } from './pages/DemoTasks.jsx'
import { LtSubmitForm, LtTasksList } from './pages/Leitu.jsx'
import EnvironmentHealth, { EnvironmentBadge } from './components/EnvironmentHealth.jsx'
import './index.css'

// 导航：四个一级模块（AI生产 / AI测试 / AI巡检 / AI质检），模块内挂子模块与页面
// 边界：AI测试（Agent自动优化）与 AI质检（Agent质检）仅面向大模型 Agent；
//       AI巡检（巡检报告中心 / 规则版话术优化）仅面向规则版话术，问题不流入 AI测试。
const navGroups = [
  {
    label: '工单中心',
    icon: ClipboardList,
    children: [
      {
        label: '工单管理',
        icon: ClipboardList,
        items: [
          { to: '/gd/new', label: '工单提交', icon: FilePlus2, end: true },
          { to: '/gd/orders', label: '工单库', icon: Library },
          { to: '/gd/analytics', label: '工单分析', icon: FileBarChart2 },
        ],
      },
    ],
  },
  {
    label: 'AI生产',
    icon: Sparkles,
    children: [
      {
        label: '关键词生成',
        icon: KeyRound,
        items: [
          { to: '/kw/new', label: '提交入口', icon: MessageSquarePlus, end: true },
          { to: '/kw/tasks', label: '任务库', icon: Library },
        ],
      },
      {
        label: '相似问泛化',
        icon: Sparkles,
        items: [
          { to: '/xs/new', label: '任务提交', icon: Sparkles, end: true },
          { to: '/xs/tasks', label: '任务清单', icon: ListChecks },
        ],
      },
      {
        label: 'Agent-demo生成',
        icon: Bot,
        items: [
          { to: '/demo/new', label: '任务提交', icon: FilePlus2, end: true },
          { to: '/demo/tasks', label: '任务库', icon: Library },
        ],
      },
      {
        label: '垒土创建',
        icon: GitBranch,
        items: [
          { to: '/lt/branch', label: '创建垒土分支', icon: GitBranch, end: true },
          { to: '/lt/question', label: '创建垒土知识库', icon: BookOpen, end: true },
        ],
      },
    ],
  },
  {
    label: 'AI测试',
    icon: Bot,
    children: [
      {
        label: 'Agent自动优化',
        icon: Bot,
        items: [
          { to: '/ao/new', label: '任务提交', icon: FilePlus2, end: true },
          { to: '/ao/tasks', label: '任务库', icon: Library },
          { to: '/ao/regression', label: '质检回归测试', icon: FlaskConical },
        ],
      },
    ],
  },
  {
    label: 'AI巡检',
    icon: ScanSearch,
    children: [
      {
        label: '巡检报告中心',
        icon: ScanSearch,
        items: [
          { to: '/xj/submit', label: '需求提交', icon: ClipboardList },
          { to: '/xj/reports', label: '报告提取', icon: FileBarChart2 },
        ],
      },
      {
        label: 'Saas规则版话术优化',
        icon: SlidersHorizontal,
        items: [
          { to: '/', label: '任务提交', icon: ClipboardList, end: true },
          { to: '/tasks', label: '任务库', icon: Library },
        ],
      },
      {
        label: '私有化规则版话术优化',
        icon: Package,
        items: [
          { to: '/sy/new', label: '任务提交', icon: Upload, end: true },
          { to: '/sy/tasks', label: '执行结果', icon: FileCheck },
        ],
      },
    ],
  },
  {
    label: 'AI质检',
    icon: ShieldCheck,
    children: [
      {
        label: 'Agent质检',
        icon: ShieldCheck,
        items: [
          { to: '/zj/new', label: '需求提交', icon: FileText, end: true },
          { to: '/zj/issues', label: '质检问题清单', icon: ScanSearch },
          { to: '/zj/tasks', label: '任务库', icon: Library },
        ],
      },
    ],
  },
]

function Shell({ children }) {
  const location = useLocation()
  const [user, setUser] = useState(null)
  useEffect(() => {
    apiFetch('/api/auth/me').then(r => r.ok && r.json()).then(setUser).catch(() => {})
  }, [])
  // 折叠状态：一级（模块）+ 二级（子模块，键为 `模块/子模块`）都默认展开
  const [openSet, setOpenSet] = useState(() => {
    const init = {}
    for (const g of navGroups) {
      init[g.label] = true
      for (const sub of g.children || []) init[`${g.label}/${sub.label}`] = true
    }
    return init
  })
  // 当前路由命中的子模块自动展开（折叠后跳转/刷新仍能看到所在位置）
  useEffect(() => {
    const active = []
    for (const g of navGroups) {
      for (const sub of g.children || []) {
        if (sub.items.some(n => location.pathname === n.to || (!n.end && location.pathname.startsWith(n.to + '/')))) {
          active.push(`${g.label}/${sub.label}`)
        }
      }
    }
    if (!active.length) return
    setOpenSet(prev => {
      const next = { ...prev }
      let changed = false
      for (const k of active) if (!next[k]) { next[k] = true; changed = true }
      return changed ? next : prev
    })
  }, [location.pathname])
  const toggle = label => setOpenSet(prev => ({ ...prev, [label]: !prev[label] }))

  return (
    <div className="flex h-full">
      <aside className="w-60 shrink-0 border-r border-sidebar-border bg-sidebar hidden lg:flex flex-col">
        <div className="flex items-center gap-2.5 px-5 py-[18px] border-b border-sidebar-border">
          <img src={appPath('/favicon.svg')} alt="logo" className="h-8 w-8 rounded-[10px] shadow-sm" />
          <div className="min-w-0">
            <div className="text-[14px] font-semibold leading-tight tracking-tight">政企部AI运营中心</div>
            <div className="text-[11px] text-muted-foreground truncate">话术质量运营平台</div>
          </div>
        </div>
        <nav className="flex-1 px-3 py-3 space-y-4 overflow-auto">
          {navGroups.map(g => (
            <div key={g.label}>
              {/* 一级模块标题：点击折叠/展开 */}
              <button onClick={() => toggle(g.label)}
                className="group w-full flex items-center gap-1.5 px-3 py-1.5 text-left text-[14px] font-bold tracking-wide text-foreground hover:text-foreground transition">
                {g.icon && <g.icon size={15} className="shrink-0" />}
                <span className="flex-1 truncate">{g.label}</span>
                <ChevronDown size={14}
                  className={`shrink-0 opacity-60 transition-transform duration-200 ${openSet[g.label] ? '' : '-rotate-90'}`} />
              </button>
              {/* 二级：子模块（label + items） */}
              {openSet[g.label] && (
                <div className="mt-1.5 ml-[10px] space-y-2.5 border-l border-sidebar-border pl-1.5">
                  {(g.children || []).map(sub => (
                    <div key={sub.label}>
                      {/* 二级子模块标题：点击折叠/展开 */}
                      <button onClick={() => toggle(`${g.label}/${sub.label}`)}
                        className="group w-full flex items-center gap-1.5 px-2.5 py-1 text-left text-[13px] font-semibold text-foreground/85 hover:text-foreground transition">
                        {sub.icon && <sub.icon size={13} className="shrink-0" />}
                        <span className="flex-1 truncate">{sub.label}</span>
                        <ChevronDown size={12}
                          className={`shrink-0 opacity-60 transition-transform duration-200 ${openSet[`${g.label}/${sub.label}`] ? '' : '-rotate-90'}`} />
                      </button>
                      {openSet[`${g.label}/${sub.label}`] && (
                        <div className="mt-0.5 space-y-px">
                          {sub.items.map(n => (
                            <NavLink key={n.to} to={n.to} end={n.end}
                              className={({ isActive }) => `relative flex items-center gap-2 rounded-lg px-2.5 py-[5px] text-[12px] transition
                                ${isActive
                                  ? 'bg-sidebar-accent text-sidebar-accent-foreground font-medium'
                                  : 'text-muted-foreground hover:bg-secondary hover:text-foreground'}`}>
                              {({ isActive }) => (
                                <>
                                  {isActive && <span className="absolute -left-[7px] top-1/2 -translate-y-1/2 h-3.5 w-[2px] rounded-full bg-primary" />}
                                  <n.icon size={12} className="shrink-0" />
                                  <span className="truncate">{n.label}</span>
                                </>
                              )}
                            </NavLink>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </nav>
        <div className="px-5 py-3 text-[11px] leading-relaxed text-muted-foreground/80 border-t border-sidebar-border">
          <div className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-success inline-block" />
            正则库：租户 67966（公安 SaaS 测试）
          </div>
          <EnvironmentBadge />
        </div>
        <div className="px-3 py-3 border-t border-sidebar-border">
          <NavLink to="/feedback" className={({isActive})=>`flex items-center gap-2 rounded-lg px-3 py-2 text-sm transition ${isActive?'bg-sidebar-accent text-sidebar-accent-foreground font-medium':'text-muted-foreground hover:bg-secondary hover:text-foreground'}`}><MessageSquarePlus size={16}/><span>问题反馈</span></NavLink>
        </div>
      </aside>
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 border-b border-border bg-card/85 backdrop-blur flex items-center justify-between px-6">
          <div className="hidden sm:block text-[13px] text-muted-foreground">政企 AI 外呼 · 话术质量运营</div>
          <div className="flex items-center gap-3 text-sm text-muted-foreground">
            <NavLink to="/feedback" className="lg:hidden text-xs text-primary">问题反馈</NavLink>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-success inline-block" />
              {user?.name || 'AI 运营中心'}
            </span>
            <form method="post" action={appPath('/auth/logout')}>
              <button className="text-xs hover:underline" type="submit">退出工作台</button>
            </form>
          </div>
        </header>
        <main className="flex-1 overflow-auto">{children}</main>
      </div>
    </div>
  )
}

// 垒土创建：分支 / 知识库（三级页面）
function LtBranchPage() {
  return (
    <div className="p-6">
      <div className="mb-5">
        <h1 className="text-lg font-semibold flex items-center gap-2"><GitBranch size={18} />创建垒土分支</h1>
        <p className="text-xs text-muted-foreground mt-0.5">绑定垒土场景，自动建全局正则分支并走完审核闭环（leitu-branch-question 技能）</p>
      </div>
      <LtSubmitForm kind="branch" title="分支" namePh="例：临平街道" />
      <div className="mt-10"><LtTasksList kind="branch" title="已创建的分支及其审核/导入状态" icon={GitBranch} /></div>
    </div>
  )
}

function LtQuestionPage() {
  return (
    <div className="p-6">
      <div className="mb-5">
        <h1 className="text-lg font-semibold flex items-center gap-2"><BookOpen size={18} />创建垒土知识库</h1>
        <p className="text-xs text-muted-foreground mt-0.5">绑定垒土场景，自动建全局正则问题库条目并走完审核闭环（leitu-branch-question 技能）</p>
      </div>
      <LtSubmitForm kind="question" title="知识库" namePh="例：低保补贴发放时间" />
      <div className="mt-10"><LtTasksList kind="question" title="已创建的知识库条目及其审核/导入状态" icon={BookOpen} /></div>
    </div>
  )
}

createRoot(document.getElementById('root')).render(
  <BrowserRouter basename={import.meta.env.BASE_URL}>
    <Shell>
      <Routes>
        <Route path="/" element={<TaskSubmit />} />
        <Route path="/gd/new" element={<GdNew />} />
        <Route path="/gd/orders" element={<GdOrders />} />
        <Route path="/gd/analytics" element={<Suspense fallback={<div className="p-6 text-sm text-muted-foreground">正在打开工单分析…</div>}><GdAnalytics /></Suspense>} />
        <Route path="/feedback" element={<Suspense fallback={<div className="p-6 text-sm text-muted-foreground">正在打开问题反馈…</div>}><Feedback /></Suspense>} />
        <Route path="/xj/submit" element={<XjSubmit />} />
        <Route path="/xj/reports" element={<XjReports />} />
        <Route path="/tasks" element={<Tasks />} />
        <Route path="/tasks/:id" element={<TaskDetail />} />
        <Route path="/libs/:kind" element={<Libs />} />
        <Route path="/kw/new" element={<KwSubmit />} />
        <Route path="/kw/tasks" element={<KwTasks />} />
        <Route path="/kw/tasks/single/:id" element={<KwSingleDetail />} />
        <Route path="/kw/tasks/batch/:id" element={<KwBatchDetail />} />
        <Route path="/kw/single" element={<Navigate to="/kw/new?mode=single" replace />} />
        <Route path="/kw/single/tasks" element={<Navigate to="/kw/tasks?mode=single" replace />} />
        <Route path="/kw/single/tasks/:id" element={<KwLegacyDetail mode="single" />} />
        <Route path="/kw/batch" element={<Navigate to="/kw/new?mode=batch" replace />} />
        <Route path="/kw/batch/tasks" element={<Navigate to="/kw/tasks?mode=batch" replace />} />
        <Route path="/kw/batch/tasks/:id" element={<KwLegacyDetail mode="batch" />} />
        <Route path="/sy/new" element={<SyNew />} />
        <Route path="/sy/tasks" element={<SyTasks />} />
        <Route path="/sy/tasks/:id" element={<SyTaskDetail />} />
        <Route path="/zj/new" element={<ZjNew />} />
        <Route path="/zj/issues" element={<ZjIssues />} />
        <Route path="/zj/tasks" element={<ZjTasks />} />
        <Route path="/zj/tasks/:id" element={<ZjTaskDetail />} />
        <Route path="/xs/new" element={<XsNew />} />
        <Route path="/xs/tasks" element={<XsTasks />} />
        <Route path="/xs/tasks/:id" element={<XsTaskDetail />} />
        <Route path="/demo/new" element={<DemoNew />} />
        <Route path="/demo/tasks" element={<DemoTasks />} />
        <Route path="/demo/tasks/:id" element={<DemoTaskDetail />} />
        <Route path="/lt/branch" element={<LtBranchPage />} />
        <Route path="/lt/question" element={<LtQuestionPage />} />
        <Route path="/ao/new" element={<AoNew />} />
        <Route path="/ao/tasks" element={<AoTasks />} />
        <Route path="/ao/tasks/:id" element={<AoTaskDetail />} />
        <Route path="/ao/regression" element={<AoRegression />} />
        <Route path="/planet/qr" element={<PlanetQr />} />
        <Route path="/env" element={<EnvironmentHealth />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Shell>
  </BrowserRouter>
)
