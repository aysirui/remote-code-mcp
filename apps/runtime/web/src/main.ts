import 'element-plus/dist/index.css'
import '../../../ui/theme.css'
import './styles/style.css'

import { createApp } from 'vue'

import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'

import App from './App.vue'
import { useLocalSession } from './composables/use-local-session'
import { createRuntimeRouter } from './router'

const session = useLocalSession()
const router = createRuntimeRouter(session.acceptFragment)
createApp(App, { session }).use(ElementPlus, { locale: zhCn }).use(router).mount('#app')
