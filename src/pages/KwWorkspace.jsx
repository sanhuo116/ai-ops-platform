import React from 'react'
import { Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom'
import KwSingle from './KwSingle.jsx'
import KwBatch from './KwBatch.jsx'
import KwSingleTasks from './KwSingleTasks.jsx'
import KwBatchTasks from './KwBatchTasks.jsx'

export function KwSubmit() {
  const [params] = useSearchParams()
  const batch = params.get('mode') === 'batch'
  // 保留两份表单的草稿、文件和已提交任务，切换方式不会丢失输入或中断轮询。
  return <>
    <div hidden={batch}><KwSingle /></div>
    <div hidden={!batch}><KwBatch /></div>
  </>
}

export function KwTasks() {
  const [params] = useSearchParams()
  return params.get('mode') === 'batch' ? <KwBatchTasks /> : <KwSingleTasks />
}

export function KwLegacyDetail({ mode }) {
  const { id } = useParams()
  const { search, hash } = useLocation()
  return <Navigate replace to={`/kw/tasks/${mode}/${encodeURIComponent(id)}${search}${hash}`} />
}
